# `@molcrafts/molvis-sketch-viewer`

CDN bundle and bundler API for the `molvis-sketch` custom element. Published
separately from the `@molcrafts/molvis-sketch` engine.

```html
<script
  type="module"
  src="https://cdn.jsdelivr.net/npm/@molcrafts/molvis-sketch-viewer@0.4.0/dist/main.js"
></script>

<molvis-sketch height="360px"></molvis-sketch>
```

```ts
import "@molcrafts/molvis-sketch-viewer";
```

The engine API (`SketchBoard`, `SketchComposer`) stays on
`@molcrafts/molvis-sketch`. Bundlers that already import the engine should
call `defineMolvisSketch` from `@molcrafts/molvis-sketch-viewer/element`
instead of loading the CDN bundle.

3D docs use `@molcrafts/molvis-stage-viewer`.

## Standalone Sketch editor

The editor saves completed edits in the current browser tab. Reloading the
tab restores the drawing, including shapes and text. Use **Save Sketch document** in the command bar to keep a copy for another tab or browser session.

## 2D beside 3D

The MolVis workbench shows a drawing beside the 3D scene: the toolbar's
**2D sketch** button opens the drawing of the structure in front in a tab to
the left of its 3D view, and the two stay in step through the sketch–stage
link (`@molcrafts/molvis-sketch-viewer/link`).

A drawing enters the 3D scene as its structure: flat (x and y in Å, z = 0)
with only the hydrogens that were drawn. The scene's pipeline makes it 3D —
add **Add Hydrogens**, **Generate 3D Conformer** and **Optimize Geometry**
to the pipeline, in that order, and every drawing is turned into a 3D
molecule the same way. Removing them shows the flat drawing again. Opened
beside a scene that already holds a molecule, the sketch first takes on that
molecule; a 3D change reaches the drawing once it is saved to the scene. A
scene of more than 500 atoms or of several frames is not drawn.

**Generate 3D Conformer** does not read wedge bonds: a drawn stereocenter
may embed as either isomer.

## Build

```bash
npm run build -w @molcrafts/molvis-sketch-viewer
```

Page / plugin / vsc-ext builds do not run this.
