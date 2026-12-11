// bb-plugin-plantuml — BB plugin frontend entry.
//
// Registers a `fileOpener` for .puml / .plantuml / .iuml files that renders
// the diagram as an SVG image in a side-panel tab, with a source view, dark
// mode toggle and zoom controls. The SVG arrives from the plugin's server
// (local PlantUML engine or a Kroki/PlantUML server) and is displayed as a
// data URL so diagram source never executes in the app.
import { useEffect, useMemo, useState } from "react";
import {
  definePluginApp,
  experimental_SourceCode as SourceCode,
  experimental_useCodeTheme,
  experimental_useTabVisible,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { PluginFileOpenerProps } from "@get-bb/plugin-sdk/app";
import type { rpcContract, RenderOutputDto } from "./server";
import { posix } from "./lib/posix";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

type ReadState =
  | { phase: "loading" }
  | { phase: "text"; content: string; includePath: string | null }
  | { phase: "error"; message: string };

type RenderState =
  | { phase: "idle" }
  | { phase: "busy" }
  | { phase: "done"; result: RenderOutputDto }
  | { phase: "failed"; message: string; engineLabel: string | null };

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

function describeError(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}

function toDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

function PlantUmlViewer({ path, source, experimental_lineRange, Original }: PluginFileOpenerProps) {
  const rpc = useRpc<typeof rpcContract>();
  const tabVisible = experimental_useTabVisible();
  const { mode } = experimental_useCodeTheme();
  const [readState, setReadState] = useState<ReadState>({ phase: "loading" });
  const [renderState, setRenderState] = useState<RenderState>({ phase: "idle" });
  const [view, setView] = useState<"diagram" | "source">("diagram");
  const [darkMode, setDarkMode] = useState<boolean>(mode === "dark");
  const [fit, setFit] = useState(true);
  const [zoomStep, setZoomStep] = useState(3); // index into ZOOM_STEPS → 1x
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    setDarkMode(mode === "dark");
  }, [mode]);

  // Load the file's text through the plugin server (bb.sdk.files).
  useEffect(() => {
    if (!tabVisible) return;
    let cancelled = false;
    setReadState({ phase: "loading" });
    rpc
      .call("read", { path, source })
      .then((result) => {
        if (cancelled) return;
        if (result.kind === "text") {
          setReadState({
            phase: "text",
            content: result.content,
            includePath: posix.dirname(result.absolutePath),
          });
        } else {
          setReadState({
            phase: "error",
            message: result.reason,
          });
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setReadState({ phase: "error", message: describeError(cause) });
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, path, source, nonce, tabVisible]);

  // Render the diagram whenever its content or dark-mode choice changes.
  useEffect(() => {
    if (!tabVisible || readState.phase !== "text") return;
    let cancelled = false;
    setRenderState({ phase: "busy" });
    rpc
      .call("render", {
        source: readState.content,
        darkMode,
        includePath: readState.includePath,
      })
      .then((result) => {
        if (cancelled) return;
        setRenderState(
          result.error === null
            ? { phase: "done", result }
            : { phase: "failed", message: result.error, engineLabel: result.engineLabel },
        );
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setRenderState({ phase: "failed", message: describeError(cause), engineLabel: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, readState, darkMode, tabVisible]);

  const dataUrl = useMemo(
    () =>
      renderState.phase === "done" && renderState.result.svg !== null
        ? toDataUrl(renderState.result.svg)
        : null,
    [renderState],
  );

  const engineLabel =
    renderState.phase === "done"
      ? renderState.result.engineLabel
      : renderState.phase === "failed"
        ? renderState.engineLabel
        : null;

  const highlight =
    experimental_lineRange === null || experimental_lineRange === undefined
      ? null
      : {
          start: experimental_lineRange.startLineNumber,
          end: experimental_lineRange.endLineNumber,
        };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        <div className="flex items-center rounded-md border border-border p-0.5" role="group" aria-label="View">
          <ToolbarToggle active={view === "diagram"} onClick={() => setView("diagram")}>
            <Icon name="Eye" className="size-3.5" />
            Diagram
          </ToolbarToggle>
          <ToolbarToggle
            active={view === "source"}
            disabled={readState.phase !== "text"}
            onClick={() => setView("source")}
          >
            <Icon name="Code" className="size-3.5" />
            Source
          </ToolbarToggle>
        </div>

        <button
          type="button"
          aria-pressed={darkMode}
          onClick={() => setDarkMode((value) => !value)}
          className="inline-flex h-7 items-center rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {darkMode ? "Dark" : "Light"}
        </button>

        <div className="flex items-center rounded-md border border-border p-0.5" role="group" aria-label="Zoom">
          <ToolbarIconButton
            label="Zoom out"
            disabled={fit || zoomStep === 0}
            onClick={() => {
              setFit(false);
              setZoomStep((step) => Math.max(0, step - 1));
            }}
          >
            <Icon name="ZoomOut" className="size-3.5" />
          </ToolbarIconButton>
          <button
            type="button"
            aria-pressed={fit}
            onClick={() => setFit((value) => !value)}
            data-on={fit}
            className="inline-flex h-6 min-w-14 items-center justify-center rounded-[5px] px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground data-[on=true]:bg-accent data-[on=true]:text-accent-foreground"
          >
            {fit ? "Fit" : `${Math.round(ZOOM_STEPS[zoomStep]! * 100)}%`}
          </button>
          <ToolbarIconButton
            label="Zoom in"
            disabled={fit || zoomStep === ZOOM_STEPS.length - 1}
            onClick={() => {
              setFit(false);
              setZoomStep((step) => Math.min(ZOOM_STEPS.length - 1, step + 1));
            }}
          >
            <Icon name="ZoomIn" className="size-3.5" />
          </ToolbarIconButton>
        </div>

        <span className="flex-1" />
        {engineLabel !== null ? (
          <span className="max-w-40 truncate text-xs text-muted-foreground" title={engineLabel}>
            {engineLabel}
          </span>
        ) : null}
        <ToolbarIconButton label="Reload this file" onClick={() => setNonce((value) => value + 1)}>
          <Icon name="ArrowReloadHorizontal" className="size-3.5" />
        </ToolbarIconButton>
      </div>

      <div className="min-h-0 flex-1">
        {readState.phase === "loading" ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            Loading {path.split("/").pop()}…
          </div>
        ) : readState.phase === "error" ? (
          <ErrorCard
            title="Could not open this file"
            message={readState.message}
            onRetry={() => setNonce((value) => value + 1)}
          />
        ) : view === "source" ? (
          <SourceCode
            content={readState.content}
            path={path}
            overflow="scroll"
            highlightedLines={highlight}
          />
        ) : renderState.phase === "busy" || renderState.phase === "idle" ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            Rendering diagram…
          </div>
        ) : renderState.phase === "failed" ? (
          <ErrorCard
            title="Could not render this diagram"
            message={renderState.message}
            onRetry={() => setNonce((value) => value + 1)}
          />
        ) : dataUrl === null ? (
          <Original />
        ) : (
          <div className="h-full overflow-auto">
            <div
              className={cn(
                "rounded-lg p-4",
                fit ? "w-full" : "w-fit",
                darkMode ? "bg-[#1b1b1b]" : "bg-white",
              )}
            >
              <img
                src={dataUrl}
                alt={`PlantUML diagram for ${path}`}
                className={cn("block select-none", fit ? "h-auto w-full" : "max-w-none")}
                style={fit ? undefined : { zoom: ZOOM_STEPS[zoomStep]! }}
                draggable={false}
              />
            </div>
          </div>
        )}
      </div>

      {renderState.phase === "done" && renderState.result.warning !== null ? (
        <div className="shrink-0 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
          {renderState.result.warning}
        </div>
      ) : null}
    </div>
  );
}

function ErrorCard({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md rounded-lg border border-border bg-card px-4 py-3 text-sm">
        <p className="font-medium text-destructive">{title}</p>
        <p className="mt-1 break-words text-muted-foreground">{message}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent"
        >
          Retry
        </button>
      </div>
    </div>
  );
}

function ToolbarToggle({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled === true}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-xs font-medium transition-colors disabled:opacity-40",
        active
          ? "bg-accent text-accent-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function ToolbarIconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled === true}
      onClick={onClick}
      className="inline-flex h-6 items-center rounded-[5px] px-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
    >
      {children}
    </button>
  );
}

export default definePluginApp((app) => {
  app.slots.fileOpener({
    id: "plantuml-diagram",
    title: "PlantUML diagram",
    extensions: ["puml", "plantuml", "iuml"],
    component: PlantUmlViewer,
  });
});
