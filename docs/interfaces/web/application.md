# Mount and load a Web application

An imperative Web integration has three explicit phases: create the app, load a
source, and start/observe its lifecycle.

## Create a container

MolVis sizes its canvas from the host element, so the element must have a real
height:

```html
<div id="viewer"></div>

<style>
  #viewer {
    width: 100%;
    height: 70vh;
    min-height: 420px;
  }
</style>
```

## Mount the application

```typescript
import { mountMolvis } from "@molcrafts/molvis-stage";
import { loadFileContent } from "@molcrafts/molvis-stage/io";

const host = document.querySelector<HTMLElement>("#viewer")!;
const app = mountMolvis(host, {
  showUI: true,
  canvas: { antialias: true },
});

await app.start();
```

`mountMolvis` creates one `MolvisApp`, BabylonJS engine, world, pipeline, and UI
inside the container. `start()` is idempotent and begins the render loop.

## Load a text structure

```typescript
const response = await fetch("/structures/aspirin.sdf");
if (!response.ok) throw new Error(`HTTP ${response.status}`);

const sdf = await response.text();
await loadFileContent(app, sdf, "aspirin.sdf", "sdf");
await app.setRepresentation("ball-and-stick");
app.world.fit();
```

The loader constructs a trajectory/data source, attaches the default drawing
modifiers, and runs the pipeline. Use `Uint8Array` for binary formats and the
Zarr helpers for directory-backed trajectories.

## Download a structure in Edit mode

In **Edit → Download**, choose **PDB** and enter a four-character ID such as
`1CRN`, or choose **AlphaFold DB** and enter a UniProt accession such as
`P69905`. **URL** accepts an HTTP or HTTPS link to a supported text structure
file, such as `water.xyz` or `protein.cif`. The server must allow browser access.
**PubChem** accepts a compound name or CID.

Press **Enter** or the download button. MolVis uses the first model for
placement. Click the canvas to place copies and press **Esc** to finish.

## Drop files on the canvas

In the MolVis web app, drop a topology and its trajectory together, with the
topology first. The app opens files in drop order, waiting for the viewer and
any earlier loads. The first file in an empty scene starts it. Subsequent files
add to the scene. **Cancel** in the unsaved edits dialog skips only the named
file. If a file fails, the app continues and lists failed files on the canvas.

## Run a command in the web app

Open **Search** or press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS).
Type a command name, then click it or press **Enter**. Selecting an enabled
command closes the palette immediately. Disabled commands leave it open.

If **Save scene**, **Undo**, **Redo**, or a plugin command fails, the viewer
shows one dismissible alert with the command name and error details, even
if the command finishes after the palette closes. Plugin authors should
return the command’s promise so MolVis can report asynchronous failures.

## Respond to state

```typescript
const removeModeListener = app.events.on("mode-change", (mode) => {
  console.log("active mode:", mode);
});
```

Keep ownership clear: the code that mounts the app should also call
`removeModeListener()`, remove its other event listeners, and call
`app.destroy()`.

## Clear stored data in the MolVis app

Open the command palette with **Ctrl+Shift+P** or **⌘+Shift+P**.
**Clear cache** removes cached files and caches declared by active plugins.
**Reset MolVis…** lets you choose groups before restarting the viewer. Select
**Appearance & settings** to remove the saved theme, viewer settings and panel
layout. Plugin installation records are a separate choice.

An **unreadable** group can still be cleared. Both commands try every selected
group and report any failures. If reset fails, the viewer stays open and only
the failed groups remain checked for retry. Canceling leaves already cleared
data erased.

Continue with [Web Components](components.md) for declarative embeds.
