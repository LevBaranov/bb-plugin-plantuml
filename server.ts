// bb-plugin-plantuml — BB plugin backend entry.
//
// Registers the backend for the PlantUML `fileOpener` (app.tsx): a `read`
// RPC that loads a live file's text through `bb.sdk.files` (same source
// resolution rules as BB's own openers) and a `render` RPC that turns
// PlantUML source into an SVG, using a local PlantUML engine when one is
// available and a remote Kroki / PlantUML server otherwise.
import { execFile, spawn } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { posix } from "node:path";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { access, readdir } from "node:fs/promises";
import {
  defineRpcContract,
  type BbPluginApi,
  type PluginBbSdk,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { assertAbsoluteHostPath, joinUnderRoot } from "./lib/resolve";
import {
  buildRemoteUrl,
  excerpt,
  LruCache,
  normalizeSource,
  remoteHostLabel,
  compareEngineNames,
  type RemoteKind,
} from "./lib/render";

const execFileAsync = promisify(execFile);

/** Caps for the render pipeline. Generous for real-world diagrams. */
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const LOCAL_RENDER_TIMEOUT_MS = 30_000;
const REMOTE_RENDER_TIMEOUT_MS = 30_000;
const ENGINE_PROBE_TTL_MS = 5 * 60_000;
const HTTP_URL_SCHEMA = z
  .string()
  .refine(
    (value) => {
      try {
        const url = new URL(value.trim());
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    },
    "Expected an http(s) server URL.",
  );

/** The file opener's source descriptor, as it arrives from the frontend. */
const fileSourceSchema = z
  .object({
    kind: z.enum(["host", "thread-storage", "workspace"]),
    threadId: z.string().nullable(),
    environmentId: z.string().nullable(),
    projectId: z.string().nullable(),
    experimental_hostId: z.string().optional(),
  })
  .strict();

const readInput = z
  .object({
    path: z.string().min(1).max(8192),
    source: fileSourceSchema,
  })
  .strict();

const readOutput = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("text"),
      content: z.string(),
      sha256: z.string(),
      sizeBytes: z.number().int().nonnegative(),
      absolutePath: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("unsupported"),
      reason: z.string(),
    })
    .strict(),
]);

const renderInput = z
  .object({
    source: z.string().min(1).max(MAX_SOURCE_BYTES),
    darkMode: z.boolean(),
    /** Absolute directory of the rendered file, so `!include` resolves. */
    includePath: z.string().min(1).max(8192).nullable(),
  })
  .strict();

const renderOutput = z
  .object({
    svg: z.string().nullable(),
    error: z.string().nullable(),
    warning: z.string().nullable(),
    engine: z.enum(["local", "remote", "none"]),
    engineLabel: z.string().nullable(),
  })
  .strict();

export const rpcContract = defineRpcContract({
  read: { input: readInput, output: readOutput },
  render: { input: renderInput, output: renderOutput },
});

type RenderOutput = z.infer<typeof renderOutput>;
export type ReadOutputDto = z.infer<typeof readOutput>;
export type RenderOutputDto = RenderOutput;
type LocalEngine = { path: string; label: string };

/**
 * Resolve a file opener `{ path, source }` pair into the absolute read
 * target `bb.sdk.files.read` expects. Mirrors BB's monaco-editor opener.
 */
export async function resolveFileTarget(
  sdk: PluginBbSdk,
  source: z.infer<typeof fileSourceSchema>,
  path: string,
): Promise<{ path: string; hostId?: string }> {
  if (source.kind === "thread-storage") {
    if (source.threadId === null) {
      throw new Error("This thread-storage file has no thread.");
    }
    const location = await sdk.threads.storageLocation({
      threadId: source.threadId,
    });
    return {
      path: joinUnderRoot(location.storageRootPath, path),
      hostId: location.hostId,
    };
  }
  if (source.kind === "workspace" && source.environmentId === null) {
    if (source.projectId === null) {
      throw new Error("This file has no environment or project.");
    }
    const project = await sdk.projects.get({ projectId: source.projectId });
    const checkouts = project.sources;
    const checkout =
      source.experimental_hostId === undefined
        ? (checkouts.find((candidate) => candidate.isDefault) ??
          checkouts[0])
        : checkouts.find(
            (candidate) => candidate.hostId === source.experimental_hostId,
          );
    if (checkout === undefined) {
      throw new Error("This project has no matching source checkout.");
    }
    return {
      path: joinUnderRoot(checkout.path, path),
      hostId: checkout.hostId,
    };
  }
  if (source.environmentId === null) {
    throw new Error("This file has no environment to resolve it against.");
  }
  const environment = await sdk.environments.get({
    environmentId: source.environmentId,
  });
  if (source.kind === "host") {
    return {
      path: assertAbsoluteHostPath(path),
      ...(environment.hostId ? { hostId: environment.hostId } : {}),
    };
  }
  if (!environment.path) {
    throw new Error("This environment has no workspace path.");
  }
  return {
    path: joinUnderRoot(environment.path, path),
    ...(environment.hostId ? { hostId: environment.hostId } : {}),
  };
}

/** Spawn a local PlantUML engine with `-tsvg -pipe` and collect its SVG. */
export async function renderLocally(
  enginePath: string,
  source: string,
  flags: string[],
  includePath: string | null,
): Promise<{ svg: string | null; error: string | null }> {
  const child = spawn(enginePath, ["-tsvg", "-pipe", ...flags], {
    stdio: ["pipe", "pipe", "pipe"],
    ...(includePath === null
      ? {}
      : {
          cwd: includePath,
          env: { ...process.env, PLANTUML_INCLUDE_PATH: includePath },
        }),
  });
  let stdout = "";
  let stderr = "";
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let stdoutTruncated = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdoutBytes += chunk.length;
    if (stdoutBytes <= MAX_OUTPUT_BYTES) {
      stdout += chunk;
    } else {
      stdoutTruncated = true;
      child.kill("SIGKILL");
    }
  });
  child.stderr.on("data", (chunk: string) => {
    if (stderrBytes < 16_384) {
      stderr += chunk.slice(0, 16_384 - stderr.length);
      stderrBytes = stderr.length;
    }
  });
  const timedOut = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`PlantUML did not finish within ${LOCAL_RENDER_TIMEOUT_MS / 1000}s.`));
    }, LOCAL_RENDER_TIMEOUT_MS);
    child.on("close", () => clearTimeout(timer));
  });
  const closed = new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 0));
  });
  child.stdin.on("error", () => {
    /* EPIPE when the engine dies early; the exit code reports it. */
  });
  child.stdin.end(source, "utf8");
  let code: number;
  try {
    code = await Promise.race([closed, timedOut]);
  } catch (cause) {
    return {
      svg: null,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
  if (stdoutTruncated) {
    return { svg: null, error: "The rendered diagram exceeded the size limit." };
  }
  const trimmed = stdout.trimStart();
  if (code !== 0) {
    return {
      svg: null,
      error: `PlantUML exited with code ${code}${
        stderr === "" ? "" : `: ${excerpt(stderr)}`
      }`,
    };
  }
  if (!trimmed.startsWith("<")) {
    return {
      svg: null,
      error:
        stdout === ""
          ? `PlantUML produced no output${stderr === "" ? "" : `: ${excerpt(stderr)}`}`
          : `PlantUML produced unexpected output: ${excerpt(stdout)}`,
    };
  }
  return { svg: stdout, error: null };
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("PlantUML viewer loaded");

  const settings = bb.settings.define({
    renderMode: {
      type: "select",
      label: "Render mode",
      options: ["auto", "local", "remote"],
      experimental_optionLabels: {
        auto: "Auto — local engine when available, else the remote server",
        local: "Local — only the PlantUML engine on this machine",
        remote: "Remote — only the rendering server",
      },
      default: "auto",
    },
    plantumlPath: {
      type: "string",
      label: "Local PlantUML path",
      experimental_schema: z
        .string()
        .refine(
          (value) => value === "" || value.trim().startsWith("/"),
          "Leave empty for auto-detection, or set an absolute path.",
        ),
      default: "",
    },
    remoteKind: {
      type: "select",
      label: "Remote server type",
      options: ["kroki", "plantuml"],
      experimental_optionLabels: {
        kroki: "Kroki-compatible — POST <url>/plantuml/svg (self-hosted works)",
        plantuml: "PlantUML server — GET <url>/svg/<encoded> (plantuml.com style)",
      },
      default: "kroki",
    },
    remoteUrl: {
      type: "string",
      label: "Remote server URL",
      experimental_schema: HTTP_URL_SCHEMA,
      default: "https://kroki.io",
    },
  });

  /** Rendered-diagram cache; engine identity is part of the key. */
  const cache = new LruCache<string, RenderOutput>(48);

  settings.onChange(() => {
    // Engine or server settings changed: cached renders may be stale.
    cache.clear();
    engineProbe = null;
  });

  // ---- local engine discovery -------------------------------------------------
  // Order: the plugin's own setting, a `plantuml` binary on PATH, then the
  // engine cache the Diagram Fences plugin installs under
  // <dataDir>/plugins/diagram-fences/engines/ (read-only, best effort).
  let engineProbe: { atMs: number; promise: Promise<LocalEngine | null> } | null =
    null;

  async function discoverEngine(): Promise<LocalEngine | null> {
    const { plantumlPath } = await settings.get();
    const explicit = plantumlPath.trim();
    if (explicit !== "") {
      try {
        accessSync(explicit, fsConstants.F_OK);
        return {
          path: explicit,
          label: `PlantUML · ${posix.basename(explicit)}`,
        };
      } catch {
        bb.log.warn(`Configured PlantUML path does not exist: ${explicit}`);
        return null;
      }
    }
    try {
      await execFileAsync("plantuml", ["-version"], { timeout: 15_000 });
      return { path: "plantuml", label: "PlantUML · PATH" };
    } catch {
      // no plantuml on PATH — try the diagram-fences engine cache
    }
    try {
      const enginesRoot = posix.join(
        bb.server.experimental_dataDir,
        "plugins",
        "diagram-fences",
        "engines",
      );
      const entries = await readdir(enginesRoot, { withFileTypes: true });
      const names = entries
        .filter((entry) => entry.isDirectory() && /^plantuml-/i.test(entry.name))
        .map((entry) => entry.name)
        .sort(compareEngineNames);
      for (let i = names.length - 1; i >= 0; i -= 1) {
        const candidate = posix.join(enginesRoot, names[i]!, "plantuml");
        try {
          accessSync(candidate, fsConstants.F_OK);
          return { path: candidate, label: `PlantUML · ${names[i]}` };
        } catch {
          // keep looking
        }
      }
    } catch {
      // no engine cache — fall through
    }
    return null;
  }

  function probeEngine(): Promise<LocalEngine | null> {
    const now = Date.now();
    if (engineProbe !== null && now - engineProbe.atMs < ENGINE_PROBE_TTL_MS) {
      return engineProbe.promise;
    }
    const promise = discoverEngine();
    engineProbe = { atMs: now, promise };
    return promise;
  }

  // ---- rendering ---------------------------------------------------------------

  async function isUsableLocalIncludePath(path: string | null): Promise<string | null> {
    if (path === null) return null;
    try {
      await access(path);
      return path;
    } catch {
      // The file lives on another host; local includes cannot resolve.
      return null;
    }
  }

  async function renderRemotely(
    kind: RemoteKind,
    url: string,
    source: string,
  ): Promise<{ svg: string | null; error: string | null }> {
    const target = buildRemoteUrl(kind, url, source);
    try {
      const response = await fetch(target, {
        method: kind === "kroki" ? "POST" : "GET",
        ...(kind === "kroki"
          ? {
              headers: { "content-type": "text/plain" },
              body: source,
            }
          : {}),
        signal: AbortSignal.timeout(REMOTE_RENDER_TIMEOUT_MS),
      });
      if (!response.ok) {
        const body = excerpt(await response.text().catch(() => ""));
        return {
          svg: null,
          error: `The rendering server returned HTTP ${response.status}${
            body === "" ? "" : `: ${body}`
          }`,
        };
      }
      const svg = (await response.text()).trimStart();
      if (!svg.startsWith("<")) {
        return {
          svg: null,
          error: `The rendering server returned unexpected output: ${excerpt(svg)}`,
        };
      }
      return { svg, error: null };
    } catch (cause) {
      return {
        svg: null,
        error:
          cause instanceof Error
            ? `Could not reach the rendering server: ${cause.message}`
            : "Could not reach the rendering server.",
      };
    }
  }

  bb.rpc.register(rpcContract, {
    read: async ({ path, source }): Promise<z.infer<typeof readOutput>> => {
      const target = await resolveFileTarget(bb.sdk, source, path);
      const file = await bb.sdk.files.read(target);
      if (file.contentEncoding !== "utf8") {
        return {
          kind: "unsupported",
          reason: "This file is not UTF-8 text, so it cannot be a PlantUML diagram.",
        };
      }
      if (file.sizeBytes > MAX_SOURCE_BYTES) {
        return {
          kind: "unsupported",
          reason: `This file is too large to preview (${Math.round(
            file.sizeBytes / 1024 / 1024,
          )} MB).`,
        };
      }
      return {
        kind: "text",
        content: file.content,
        sha256: file.sha256,
        sizeBytes: file.sizeBytes,
        absolutePath: target.path,
      };
    },

    render: async ({ source, darkMode, includePath }): Promise<RenderOutput> => {
      const diagram = normalizeSource(source);
      const config = await settings.get();
      const usableIncludePath = await isUsableLocalIncludePath(includePath);
      const mode = config.renderMode;
      const engine = mode === "remote" ? null : await probeEngine();
      const cacheKey = [
        mode,
        engine === null ? "-" : engine.path,
        darkMode ? "dark" : "light",
        createHash("sha256").update(diagram).update(String(usableIncludePath)).digest("hex"),
      ].join("|");
      const cached = cache.get(cacheKey);
      if (cached !== undefined) return cached;

      let result: RenderOutput;
      const renderLocallyWithFlags = async (flags: string[]) =>
        engine === null
          ? null
          : renderLocally(engine.path, diagram, flags, usableIncludePath);

      if (engine !== null) {
        let local = await renderLocallyWithFlags(darkMode ? ["-darkmode"] : []);
        if (local === null) {
          result = {
            svg: null,
            error: "No local PlantUML engine is available.",
            warning: null,
            engine: "none",
            engineLabel: null,
          };
        } else if (local.error !== null && darkMode) {
          // An older engine may not know -darkmode; retry without it once.
          const retry = await renderLocallyWithFlags([]);
          result =
            retry !== null && retry.svg !== null
              ? {
                  svg: retry.svg,
                  error: null,
                  warning: "Rendered without dark mode: this engine is too old for -darkmode.",
                  engine: "local",
                  engineLabel: engine.label,
                }
              : {
                  svg: null,
                  error: local.error,
                  warning: null,
                  engine: "local",
                  engineLabel: engine.label,
                };
        } else {
          result = {
            svg: local.svg,
            error: local.error,
            warning: null,
            engine: "local",
            engineLabel: engine.label,
          };
        }
      } else if (mode === "local") {
        result = {
          svg: null,
          error:
            "No local PlantUML engine was found. Set one in the plugin settings (render mode: local), install `plantuml`, or switch the render mode to auto/remote.",
          warning: null,
          engine: "none",
          engineLabel: null,
        };
      } else {
        const remoteKind =
          config.remoteKind === "plantuml" ? "plantuml" : "kroki";
        const remote = await renderRemotely(remoteKind, config.remoteUrl, diagram);
        result = {
          svg: remote.svg,
          error: remote.error,
          warning: null,
          engine: "remote",
          engineLabel: remoteHostLabel(config.remoteUrl),
        };
      }

      cache.set(cacheKey, result);
      return result;
    },
  });
}
