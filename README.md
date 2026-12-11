# bb-plugin-plantuml

A [BB](https://getbb.app) plugin that opens `.puml` / `.plantuml` / `.iuml`
files as rendered PlantUML diagrams in BB's side panel.

Renders with a local PlantUML engine when one is available (an explicit
path setting, `plantuml` on `PATH`, or the engine the Diagram Fences
plugin installs), and falls back to a Kroki-compatible or PlantUML
rendering server otherwise. Dark mode, zoom, and a source view are built
in.

## Layout

- `server.ts` — backend factory: `read` RPC (loads the file through
  `bb.sdk.files`) and `render` RPC (local engine via `-tsvg -pipe` or
  remote HTTP), with settings for render mode, engine path, and server.
- `app.tsx` — the `fileOpener` registration and the diagram viewer.
- `lib/plant64.ts` — PlantUML server URL encoding (deflate + custom base64).
- `lib/render.ts` — pure render helpers (source normalization, URL
  building, LRU cache, engine-name ordering).
- `lib/resolve.ts` — pure path helpers for the opener's `{path, source}`.

## Develop

```
npm install
bb plugin build     # or: bb plugin dev (live reload once installed)
bb plugin install .
```

Tests: `npx vitest run`
