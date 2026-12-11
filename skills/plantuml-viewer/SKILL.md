---
name: plantuml-viewer
description: "How the PlantUML Viewer plugin renders .puml / .plantuml / .iuml files as diagrams in BB's side panel — render modes, local engine discovery, remote Kroki/PlantUML servers, and troubleshooting."
---

# PlantUML Viewer

The **PlantUML Viewer** plugin (id `plantuml`) registers a `fileOpener` that
renders `.puml`, `.plantuml` and `.iuml` files as SVG diagrams in a
side-panel tab.

## What opens with it

Any live `.puml` / `.plantuml` / `.iuml` file opened in the right panel
(file links in chat, the file picker, `bb thread open`) renders as a
diagram. Sources without `@startuml … @enduml` are wrapped automatically.
Works on workspace, host, and thread-storage files.

## Controls

- **Diagram / Source** — rendered image or syntax-highlighted PlantUML
  source.
- **Dark / Light** — re-renders with PlantUML's dark mode (local engines);
  remote servers render light only.
- **Fit / Zoom** — fit to panel width or step zoom (25%–400%).
- **Reload** — re-reads the file and re-renders.
- The toolbar chip shows which engine produced the image
  (e.g. `PlantUML · plantuml-1.2026.10` or `kroki.io`).

## Render modes (Settings → PlantUML Viewer)

- **Auto** (default) — use a local PlantUML engine when one is available,
  otherwise the remote server.
- **Local** — only a local engine; an explicit error if none is found.
- **Remote** — only the remote server.

Local engine discovery, in order:

1. **Local PlantUML path** setting (absolute path to a binary or wrapper).
2. A `plantuml` binary on `PATH` (needs Java for jar wrappers).
3. The engine cache the Diagram Fences plugin installs under
   `<dataDir>/plugins/diagram-fences/engines/plantuml-*/plantuml`
   (read-only reuse; if that layout changes, auto mode falls back to the
   remote server).

Remote rendering (mode **auto** without an engine, or mode **remote**)
sends the diagram source to the configured server:

- **Kroki-compatible** (default `https://kroki.io`) — `POST
  <url>/plantuml/svg`; point it at a self-hosted Kroki for private specs.
- **PlantUML server** (e.g. `https://www.plantuml.com/plantuml`) —
  `GET <url>/svg/<deflate+base64-encoded source>`.

⚠️ Remote rendering sends the diagram text to that server — for private
diagrams, install a local engine or run your own Kroki.

## Rules and limits

- Only UTF-8 text files up to 4 MB; rendered SVG output is capped.
- The file is read once per open/refresh; renders are cached (LRU) per
  source + dark mode + engine, so toggling views and themes is instant.
- `!include` fragments resolve relative to the file's directory when a
  **local** engine renders a file that lives on this machine; remote
  servers cannot see local include files.
- Syntax errors are usually returned *as* a rendered error diagram —
  that is PlantUML's own output, shown as-is.

## Troubleshooting

- **"No local PlantUML engine was found"** — mode is `local` and nothing
  matched: set the path setting, install `plantuml`, or switch to
  auto/remote.
- **"Could not reach the rendering server"** — the Kroki/PlantUML server
  URL is wrong or unreachable; check the plugin settings.
- **"Could not read this file"** — the file is not UTF-8 text or the
  workspace/environment is gone.
