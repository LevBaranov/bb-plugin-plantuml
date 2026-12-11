## What you get

Open a `.puml`, `.plantuml`, or `.iuml` file in BB's side panel and see the
rendered diagram instead of its source text. Flip to the Source tab for the
syntax-highlighted PlantUML, switch the render between light and dark, and
zoom between fit-to-panel and 25-400%.

## How it works

- Auto mode picks a local PlantUML engine when it finds one: a path you
  configure, a `plantuml` binary on `PATH`, or the engine build the
  Diagram Fences plugin installed. Local rendering needs nothing else and
  supports `!include` fragments next to the file.
- Without a local engine, the diagram source is sent to the rendering
  server you configure - a Kroki-compatible instance or a PlantUML server.
  The default is the public kroki.io, so point the setting at your own
  server for private diagrams.
- The render mode, engine path, and server URL live in the plugin settings.
- Sources without `@startuml` / `@enduml` are wrapped automatically, and
  PlantUML's own error diagrams are shown as rendered output.

## Requirements

Works on live files wherever they live: a project workspace, another
machine, or thread storage. Local rendering needs Java only when your
`plantuml` binary requires it; remote rendering needs network access to the
configured server.
