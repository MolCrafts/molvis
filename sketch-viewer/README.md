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

The editor shipped with Python (`molvis sketch MOLECULE`) has an optional
linked 3D pane. It starts closed. Click **Show 3D structure** in the top
toolbar to open Stage on the right. The toolbar toggle and the pane's close
button both hide it.
Drag the divider, or focus it and use the arrow keys, to resize the views.
Narrow windows stack them vertically.

Stage starts in Edit mode: drag empty space to rotate the view, drag from an
atom to grow a bond and a new atom, or drag onto another atom to connect it.
An empty-space click places one atom; a drag never creates a separate fragment.

Both views edit the same connectivity. Atom and bond changes propagate in
either direction; moving the 2D drawing or navigating 3D does not rebuild
the other view. A 2D connectivity change generates a new 3D conformation;
a 3D connectivity change lays out a coherent new 2D depiction with the
current drawing colors. **Hide 3D structure** lets an active conversion finish
and releases the renderer. Reopening restores the saved coordinates if the
drawing still matches the saved connectivity. You can keep drawing while
Stage closes. Changing connectivity during the save generates a fresh
conformation on reopen. Failed generation leaves the drawing intact. Use
**Refresh linked structure** to retry.

Wedge-bond stereochemistry does not yet have a chiral-reference export from
Sketch. Linked 3D reports that limitation and keeps the 2D drawing instead
of silently generating an unspecified stereoisomer.

This composition belongs to the standalone editor host. The custom-element
CDN bundle, read-only previews and canvas-only PNG exports stay 2D; Stage's
code loads only after the editor's 3D control is activated.

## Build

```bash
npm run build -w @molcrafts/molvis-sketch-viewer
```

Page / plugin / vsc-ext builds do not run this.

In edit mode the cube command opens a linked 3D pane. Bundled applications
resolve its peer `@molcrafts/molvis-stage` from their dependency graph. When
deploying `dist/main.js` directly as a module script, map
`@molcrafts/molvis-stage` to the browser ESM bundle of the matching Stage
release in the page’s import map. The 2D board loads independently, and
opening the pane loads Stage.

For example, an application that serves its Stage ESM build at
`./assets/stage.js` can put this map before the viewer’s module script.

```html
<script type="importmap">
  { "imports": { "@molcrafts/molvis-stage": "./assets/stage.js" } }
</script>
```
