import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { FakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin, { renderLocally } from "./server";

/** The engine the Diagram Fences plugin installs on this machine, if any. */
const LOCAL_ENGINE = "/home/lev/.bb/plugins/diagram-fences/engines/plantuml-1.2026.10/plantuml";
const hasLocalEngine = existsSync(LOCAL_ENGINE);

const WORKSPACE_SOURCE = {
  kind: "workspace" as const,
  threadId: null,
  environmentId: "env_1",
  projectId: "proj_1",
};

function makeHost(options: Record<string, unknown> = {}): FakePluginHost {
  return createFakePluginHost({
    pluginId: "plantuml",
    ...options,
    sdk: {
      files: {
        read: async (args: { path: string }) => ({
          content: `@startuml\nAlice -> Bob: hi\nnote right: ${args.path}\n@enduml\n`,
          contentEncoding: "utf8",
          sha256: "abc123",
          sizeBytes: 64,
          path: args.path,
        }),
      },
      environments: {
        get: async () => ({ id: "env_1", hostId: "host_1", path: "/srv/checkout" }),
      },
      projects: {
        get: async () => ({
          sources: [
            { hostId: "host_B", isDefault: true, path: "/srv/checkoutB" },
          ],
        }),
      },
      threads: {
        storageLocation: async () => ({
          hostId: "host_S",
          storageRootPath: "/storage/thr_1",
        }),
      },
    },
  });
}

let host: FakePluginHost | null = null;

beforeEach(() => {
  host = makeHost();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await host?.harness.lifecycle.dispose();
  host = null;
});

describe("read rpc", () => {
  it("reads a workspace file through its environment", async () => {
    await plugin(host!.bb);
    const result = (await host!.harness.behavior.callRpc("read", {
      path: "docs/flow.puml",
      source: WORKSPACE_SOURCE,
    })) as Record<string, unknown>;
    expect(result.kind).toBe("text");
    expect(result.absolutePath).toBe("/srv/checkout/docs/flow.puml");
    expect(host!.harness.inspection.sdk.callsTo("files.read")[0]).toEqual([
      { path: "/srv/checkout/docs/flow.puml", hostId: "host_1" },
    ]);
  });

  it("reports binary files as unsupported", async () => {
    host!.harness.sdk.stub("files.read", async () => ({
      content: "AAAA",
      contentEncoding: "base64",
      sha256: "x",
      sizeBytes: 4,
    }));
    await plugin(host!.bb);
    const result = (await host!.harness.behavior.callRpc("read", {
      path: "diagram.puml",
      source: WORKSPACE_SOURCE,
    })) as Record<string, unknown>;
    expect(result.kind).toBe("unsupported");
  });
});

describe("render rpc (remote mode, stubbed fetch)", () => {
  function stubFetch(
    status: number,
    body: string,
    requested: { url?: string; method?: string; body?: string } = {},
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        requested.url = String(url);
        requested.method = init?.method ?? "GET";
        requested.body = typeof init?.body === "string" ? init.body : undefined;
        return new Response(body, { status });
      }),
    );
  }

  it("renders through a kroki-compatible server", async () => {
    host = makeHost({
      settings: { renderMode: "remote", remoteKind: "kroki", remoteUrl: "https://kroki.example" },
    });
    await plugin(host!.bb);
    const requested: { url?: string; method?: string; body?: string } = {};
    stubFetch(200, "<svg>ok</svg>", requested);
    const result = (await host!.harness.behavior.callRpc("render", {
      source: "Alice -> Bob",
      darkMode: false,
      includePath: null,
    })) as Record<string, unknown>;
    expect(result.svg).toContain("<svg>ok</svg>");
    expect(result.error).toBeNull();
    expect(result.engine).toBe("remote");
    expect(result.engineLabel).toBe("kroki.example");
    expect(requested.url).toBe("https://kroki.example/plantuml/svg");
    expect(requested.method).toBe("POST");
    // The source the server sends is normalized with @startuml … @enduml.
    expect(requested.body).toBe("@startuml\nAlice -> Bob\n@enduml");
  });

  it("renders through a plantuml-style server with an encoded URL", async () => {
    host = makeHost({
      settings: { renderMode: "remote", remoteKind: "plantuml", remoteUrl: "https://plantuml.example/plantuml" },
    });
    await plugin(host!.bb);
    const requested: { url?: string; method?: string } = {};
    stubFetch(200, "<svg>ok</svg>", requested);
    const result = (await host!.harness.behavior.callRpc("render", {
      source: "@startuml\nA -> B\n@enduml",
      darkMode: false,
      includePath: null,
    })) as Record<string, unknown>;
    expect(result.svg).toContain("<svg>ok</svg>");
    expect(requested.method).toBe("GET");
    expect(requested.url).toMatch(/^https:\/\/plantuml\.example\/plantuml\/svg\//);
  });

  it("surfaces server errors with the HTTP status", async () => {
    host = makeHost({
      settings: { renderMode: "remote", remoteKind: "kroki", remoteUrl: "https://kroki.example" },
    });
    await plugin(host!.bb);
    stubFetch(400, "Syntax Error? (line: 2)");
    const result = (await host!.harness.behavior.callRpc("render", {
      source: "broken",
      darkMode: false,
      includePath: null,
    })) as Record<string, unknown>;
    expect(result.svg).toBeNull();
    expect(result.error).toContain("HTTP 400");
    expect(result.engine).toBe("remote");
  });

  it("reports fetch failures as unreachable", async () => {
    host = makeHost({
      settings: { renderMode: "remote", remoteKind: "kroki", remoteUrl: "https://kroki.example" },
    });
    await plugin(host!.bb);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    const result = (await host!.harness.behavior.callRpc("render", {
      source: "A -> B",
      darkMode: false,
      includePath: null,
    })) as Record<string, unknown>;
    expect(result.svg).toBeNull();
    expect(result.error).toContain("network down");
  });
});

describe("render rpc (local mode)", () => {
  it("errors clearly when no engine is configured", async () => {
    host = makeHost({
      settings: { renderMode: "local", plantumlPath: "/nonexistent/plantuml" },
    });
    await plugin(host!.bb);
    const result = (await host!.harness.behavior.callRpc("render", {
      source: "A -> B",
      darkMode: false,
      includePath: null,
    })) as Record<string, unknown>;
    expect(result.svg).toBeNull();
    expect(result.engine).toBe("none");
    expect(result.error).toMatch(/No local PlantUML engine/);
  });

  it.skipIf(!hasLocalEngine)("renders with the configured engine", async () => {
    host = makeHost({
      settings: { renderMode: "local", plantumlPath: LOCAL_ENGINE },
    });
    await plugin(host!.bb);
    const result = (await host!.harness.behavior.callRpc("render", {
      source: "@startuml\nAlice -> Bob: hi\n@enduml",
      darkMode: false,
      includePath: null,
    })) as Record<string, unknown>;
    expect(result.error).toBeNull();
    expect(result.svg).toMatch(/<svg/);
    expect(result.engine).toBe("local");
    expect(String(result.engineLabel)).toContain("plantuml");
  });

  it.skipIf(!hasLocalEngine)("caches repeated renders of the same source", async () => {
    host = makeHost({
      settings: { renderMode: "local", plantumlPath: LOCAL_ENGINE },
    });
    await plugin(host!.bb);
    const input = { source: "@startuml\nAlice -> Bob: hi\n@enduml", darkMode: false, includePath: null };
    const first = (await host!.harness.behavior.callRpc("render", input)) as Record<string, unknown>;
    const second = (await host!.harness.behavior.callRpc("render", input)) as Record<string, unknown>;
    expect(second).toEqual(first);
  });
});

describe("renderLocally (direct)", () => {
  it.skipIf(!hasLocalEngine)("renders an SVG through -tsvg -pipe", async () => {
    const outcome = await renderLocally(
      LOCAL_ENGINE,
      "@startuml\nAlice -> Bob: hi\n@enduml",
      [],
      null,
    );
    expect(outcome.error).toBeNull();
    expect(outcome.svg).toMatch(/<svg/);
  });

  it("reports a missing engine as an error", async () => {
    const outcome = await renderLocally(
      "/nonexistent/plantuml",
      "@startuml\nA -> B\n@enduml",
      [],
      null,
    );
    expect(outcome.svg).toBeNull();
    expect(outcome.error).not.toBeNull();
  });
});
