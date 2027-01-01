# TypeScript API Reference

`@molcrafts/molvis-stage` is the TypeScript package that powers every
MolVis frontend. This page documents its public surface. For a guided
introduction see [Development → Extending](../development/extending.md).

## Install

```bash
npm install @molcrafts/molvis-stage
```

```typescript
import { mountMolvis, Molvis } from "@molcrafts/molvis-stage";
```

Hosts can import `Settings`, `DEFAULT_SETTING` and `defaultMolvisSettings`
from `@molcrafts/molvis-stage/settings` without loading browser UI elements.

MolVis targets modern browsers (ES2022, WebGL2). The Babylon.js engine
is imported as a peer dependency in source; the published bundle
vendors its own copy of `@babylonjs/*` and reaches `@molcrafts/molwasm`
(WebAssembly kernels) only through workspace-private
`@molcrafts/molvis-core/molrs`.

## Entry point

### `mountMolvis(container, config?, settings?): MolvisApp`

Creates a `MolvisApp`, attaches it to `container`, and returns the
instance. The canvas is **not** rendering yet — call `await app.start()`
to begin the render loop.

```typescript
const app = mountMolvis(document.getElementById("viewer")!, {
  showUI: true,
  canvas: { antialias: true },
});
await app.start();
```

### `attachWebSocketBridge(app, options)`

Connect a Python controller to a running app. The returned function disconnects
the bridge and is safe to call while the handshake is in progress.

```typescript
import { attachWebSocketBridge } from "@molcrafts/molvis-stage";

const disconnect = attachWebSocketBridge(app, {
  wsUrl,
  token,
  session,
  onConnected: () => console.log("Controller ready"),
  onError: (error) => console.error("Handshake failed", error),
  onDisconnected: (code, reason) =>
    console.warn("Controller disconnected", code, reason),
});
```

If the socket closes after the handshake, MolVis stops forwarding events,
removes the Session row and calls `onDisconnected` once. The scene, trajectory
and modifiers stay loaded. The reason can be empty. Calling `disconnect()` or
removing the Session row yourself skips this callback.

### `class Molvis` (alias of `MolvisApp`)

Re-exported for convenience and typing. `mountMolvis` returns a
`Molvis` instance.

## MolvisApp

The orchestrator that owns every subsystem. You rarely construct it
directly — `mountMolvis()` does that for you.

### Lifecycle

| Method                   | Purpose                                                                     |
| ------------------------ | --------------------------------------------------------------------------- |
| `start(): Promise<void>` | Boot the render loop and WASM kernels.                                      |
| `resize(): void`         | Notify the engine the container changed size. Call from a `ResizeObserver`. |
| `destroy(): void`        | Tear down the engine, free WASM resources, detach listeners.                |

### Loading structures

Prefer the I/O package for files. App methods act on an already-resolved
`Frame` or `Trajectory`.

| API                                                                                                           | Purpose                                                                                           |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `loadFileContent(app, content, filename, format?, mode?, pickBondMapping?)` from `@molcrafts/molvis-stage/io` | Data-file ingress (replace / augment / extend). Binary formats take `Uint8Array`.                 |
| `loadMrecSource(app, source, filename, mode?)` from `/io`                                                     | Open a `*.mrec` directory or `*.mrec.zip`. Auto-overlays a `frame` section beside a `trajectory`. |
| `loadFileStream(app, blob, filename, format, …)` from `/io`                                                   | Stream large text trajectories without materializing the whole file                               |
| `loadMeshOverlay(app, bytes, filename)` from `/io`                                                            | Add an STL triangle mesh as scene geometry — no data source, no frames                            |
| `sceneDropLoadMode(pipeline)` / `dropLoadMode(sources, meshes?)`                                              | Drop occupancy: empty → replace; sources or meshes → augment                                      |
| `renderFrame(frame: Frame): void`                                                                             | Draw one frame through the pipeline (style is global app state)                                   |
| `setTrajectory(traj: Trajectory): Promise<void>`                                                              | Attach a multi-frame trajectory; timeline appears automatically                                   |
| `seekFrame(index: number): void`                                                                              | Jump to a trajectory index                                                                        |
| `await app.seekFrame(index, { waitForRender: true })`                                                         | Wait for the queued trajectory draw even at the current index. A failed draw rejects the promise. |

```typescript
import { mountMolvis } from "@molcrafts/molvis-stage";
import {
  loadFileContent,
  loadMeshOverlay,
  loadMrecSource,
  sceneDropLoadMode,
} from "@molcrafts/molvis-stage/io";

const app = mountMolvis(document.getElementById("viewer")!);
await app.start();

await loadFileContent(app, pdbText, "structure.pdb");
```

### Overlay a topology, a trajectory, and a mesh

Drop onto a loaded scene uses `sceneDropLoadMode` (`augment`). Topology
(LAMMPS `.data` / mrec `frame`) and coordinates (DCD / dump / mrec
`trajectory`) compose in either order; rows align by atom `id`. An STL is
never a data source — `loadMeshOverlay` is always additive.

```typescript
await loadFileContent(app, dataText, "sys.data"); // replace
await loadFileContent(app, dcdBytes, "run.dcd", "dcd", "augment");
await loadMeshOverlay(app, stlBytes, "cavity.stl");
```

A `*.mrec` that carries both `frame` and `trajectory` opens both in one
call (`loadMrecSource`) — the same composition without two files.

To concatenate two structures (more atoms, not more frames), use
`mode: "extend"`, not augment.

When you already have a molrs `Frame`, call `app.renderFrame(frame)` after
`start()`. For a navigable single-frame trajectory, use
`await app.setTrajectory(frameToTrajectory(frame))`.

### Save and reopen a Stage project

`await serializeProject(app)` returns a project with the committed sources,
pipeline and view, each object with its zero-based trajectory index (`frame`)
and its wrapping policy (`wrap`). Every modifier saves the values of its
`schema`. Reopen the project with `await hydrateProject(app, project)`: a
missing or invalid field keeps its default.

### Point markers

`PointMarkersOverlay.create(app.scene, { points })` draws one sphere instance
per finite `position: [x, y, z]`. Each point can override the overlay’s
`radius` (default 0.35 Å) and `color` (default `"#ff6644"`). The shared
`opacity` defaults to 0.95. Call `overlay.update({ points })` to replace the
markers while keeping visibility, or pass an empty array to draw none.
Call `overlay.dispose()` to release the shared sphere and material.

### Structure optimization

`await runOptimize(app, { potential: "uff" })` relaxes the committed structure
and stages the result as one undoable edit. For UFF and MMFF, bond detection
and neighbor searches respect each periodic axis of the source orthorhombic
cell. For example, a slab periodic in x and y has no image contacts across z.
Soft springs use minimum-image distances along those same periodic axes for
bonds, angles and nonbonded repulsion.
The native UFF energy can still miss nonbonded interactions between neighbors
on opposite faces when their unwrapped separation exceeds the cutoff. Missing
cells and placeholders (any edge ≤ 1 Å) use free boundaries. Optimization
rejects triclinic cells.

### Geometry, material and complete looks

Representation controls geometry. Material controls surface shading. Coloring,
scene lighting, outlines and output quality are independent configurations.
Frame and draw methods accept molecular data only.

```typescript
await app.setMaterial("atom", { preset: "glossy", specular: 0.2 });
await app.setMaterial("bond", { preset: "matte" });
await app.setRepresentation("spacefill"); // preserves both materials
app.settings.setLighting({ ambient: 0.4, diffuse: 0.6 });
app.settings.setEffects({ outlineEnabled: true, atomOutline: 0.05 });
await app.applyVisualPreset("flat"); // explicitly replaces the complete look
```

`setMaterial` accepts `matte`, `glossy`, `illustrative` or `unlit` presets,
optionally overridden by `shading`, `specular` and `specularPower`. Without a
preset, supply all three fields. Values are validated before any state changes;
highlight coefficients and exponents must be finite and non-negative. These
controls apply to atoms and bonds; surfaces and ribbons keep their own styles.

The built-in geometry IDs are `ball-and-stick`, `ball-and-tube`, `tube`,
`metal-tube`, `wireframe`, `bubble`, `spacefill`, `skeletal` and `graph`;
`registerRepresentation` adds more and `listRepresentations()` lists them all.
Element palettes (`ovito`, `cpk`, `vivid`, `vesta`) and categorical themes
(`tab10`, `ovito`) are registries the same way: `registerElementPalette`,
`registerCategoricalTheme`, `listElementPalettes()`, `listCategoricalThemes()`
(see [Extending MolVis](../development/extending.md#representations-and-palettes)).
The `flat` complete
look uses ball-and-stick geometry with unlit materials and outlines.
`metal-tube` describes metal-element visibility, not metallic reflection.

`applyVisualPreset` applies geometry, atom/bond materials, outlines and bond
color routing as one undoable operation. It preserves the categorical palette,
data colors, background, lighting and device quality. Pure material updates
are undoable and redraw through uniforms without rebuilding atom/bond buffers.
`MolvisRenderer` remains a snapshot facade; use its `app` for material and preset
operations. Adding a material does not select a different rendering backend.

See [Molecular representations](../tutorial/representations.md).

### Volumetric rendering

`DrawIsosurfaceModifier` separates geometry mode from surface treatment:

```typescript
modifier.setStyle({
  renderMode: "both", // "surface" | "cloud" | "both"
  surfaceStyle: "contour", // "solid" | "mesh" | "contour" | "dot"
  contourSpacing: 0.45,
  cloudThreshold: 0.12,
  cloudStride: 2,
});
await app.applyPipeline({ fullRebuild: true });
```

Surface settings belong to that isosurface modifier; they do not create a
second atom/bond representation.

### Interaction

| Method                                                                           | Purpose                                                                                        |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `setMode(mode: "view" \| "select" \| "edit" \| "manipulate" \| "measure"): void` | Switch the active mode.                                                                        |
| `fit(): void`                                                                    | Fit the camera to the current scene (empty → home pose).                                       |
| `setConfig(config: Partial<MolvisConfig>): void`                                 | Apply a config delta.                                                                          |
| `save(): Promise<void>`                                                          | Trigger export. In the browser this downloads; in VSCode it writes through the extension host. |

`app.measurements` holds the distances, angles and dihedrals between atoms of
the primary object. Measure mode adds them by clicking atoms; they stay on the
canvas after the mode ends, are measured again on every frame, are cleared
when a new structure replaces the scene, and are saved in a project.
`add(kind, atoms, box)`, `setFormat({distanceUnit, angleUnit, precision})`,
`readings()` and `clear()` are its API; `measurements-change` fires on every
change.

### Select by expression over JSON-RPC

Send `selection.select_by_expression` with parameters such as
`{"expression": "element O", "op": "add"}` to add oxygen atoms to the
live selection. The operation defaults to `replace` and also accepts `add`,
`remove`, and `toggle`. After writing the active manual region, Stage replies
with `success: true` and the full live `atom_ids` and `bond_ids`. Replacing
with no matches returns two empty lists.

An unknown operation, or an expression that does not parse or names a column
the scene lacks, returns JSON-RPC error `-32602` and leaves the selection
unchanged. `app.primary.selection.selectByExpression(expression, op)` throws
in the same cases.

### Pipeline

| Accessor                         | Purpose                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------- |
| `app.pipeline: ModifierPipeline` | The modifier chain driving rendering. Append, re-order, or remove modifiers here. |
| `app.applyPipeline(): void`      | Recompute the pipeline synchronously (usually unnecessary; changes auto-apply).   |

### Events

```typescript
app.events.on("frame-change", ({ index }) => {
  /* … */
});
app.events.on("selection-change", ({ atoms, bonds }) => {
  /* … */
});
```

`app.events.emit` calls listeners in registration order without waiting for
promises. The unsubscribe function returned by `on` takes effect on the next
dispatch. If a listener throws or returns a promise that rejects, MolVis logs
the event name and original error to `console.error`. Other listeners still
run, and the failing listener stays subscribed until removed.

Event keys:

| Key                 | Payload                                  |
| ------------------- | ---------------------------------------- |
| `frame-change`      | `{ index: number }`                      |
| `frame-rendered`    | `{ index: number }`                      |
| `trajectory-change` | `{ length: number }`                     |
| `mode-change`       | `{ from: string; to: string }`           |
| `selection-change`  | `{ atoms: number[]; bonds: number[] }`   |
| `dirty-change`      | `boolean`                                |
| `history-change`    | `{ canUndo: boolean; canRedo: boolean }` |

## Configuration types

### `MolvisConfig`

Passed once at `mountMolvis` time. Missing keys fall back to
`defaultMolvisConfig`.

```typescript
interface MolvisConfig {
  showUI?: boolean;
  useRightHandedSystem?: boolean;
  ui?: {
    showInfoPanel?: boolean;
    showModePanel?: boolean;
    showViewPanel?: boolean;
    showPerfPanel?: boolean;
    showTrajPanel?: boolean;
    showContextMenu?: boolean;
  };
  canvas?: {
    antialias?: boolean;
    alpha?: boolean;
    preserveDrawingBuffer?: boolean;
    stencil?: boolean;
  };
}
```

### `MolvisSetting`

Runtime state. Lighting, effects and graphics setters emit `lighting-change`,
`effects-change` and `graphics-change`, respectively.

```typescript
interface MolvisSetting {
  cameraPanSpeed: number;
  cameraRotateSpeed: number;
  cameraZoomSpeed: number;
  cameraInertia: number;
  cameraPanInertia: number;
  cameraMinRadius: number;
  cameraMaxRadius: number | null;
  grid: {
    enabled: boolean;
    mainColor: string;
    lineColor: string;
    opacity: number;
    majorUnitFrequency: number;
    minorUnitVisibility: number;
    size: number;
  };
  lighting: {
    lightDir: [number, number, number];
    ambient: number;
    diffuse: number;
  };
  effects: {
    outlineEnabled: boolean;
    atomOutline: number;
    bondOutline: number;
    ssao: boolean; // ambient occlusion of atoms and bonds
    shadows: boolean; // soft shadows from the key light
    dof: boolean;
  };
  graphics: {
    fxaa: boolean;
    hardwareScaling: number;
  };
}
```

## Data layer

The data layer is re-exported from the `@molcrafts/molwasm` WASM package.
These classes own WASM memory; call `.free()` on any instance you
create yourself.

### `Frame`

```typescript
import { readFrames } from "@molcrafts/molvis-stage/io";

const frames = readFrames(pdbText, "structure.pdb");
const frame = frames[0]!;
const atoms = frame.get("atoms"); // throws if absent — test frame.has("atoms")

atoms.nRows; // number of atoms
atoms.view("x"); // Float64Array — view into WASM memory
atoms.copy("x"); // Float64Array — owned copy
atoms.set("element", ["C", "O", "H"]);

frame.box; // Box | undefined
frame.has("grid"); // volumetric fields live in the "grid" block
frame.get("grid").structuralShape; // [nx, ny, nz]

frame.free();
```

For full scene install (data source + pipeline), use `loadFileContent` instead
of parsing frames by hand.

### `Block`

Column-oriented storage. `set(name, data)` takes the column's array, and the
array type is the column's dtype (`block.dtype(name)`):

| Array            | dtype    | Columns                                              |
| ---------------- | -------- | ---------------------------------------------------- |
| `Float64Array`   | `f64`    | all floating columns                                 |
| `Int32Array`     | `i32`    | signed ints                                          |
| `BigUint64Array` | `u64`    | identifiers and endpoints (`id`, `type_id`, `atomi`) |
| `string[]`       | `string` | string columns (`element`, `res_name`)               |

Use `toDomainUint(values)` from `@molcrafts/molvis-core` to pack identifiers
into a new `BigUint64Array`. An array-like input can mix nonnegative safe
integer numbers and bigints from `0n` through `18446744073709551615n` inclusive.
Pass IDs above `Number.MAX_SAFE_INTEGER` as bigints to preserve every digit.
Negative values, fractions, nonfinite or unsafe numbers, and bigints above
the limit cause a `RangeError`.

Getters come in two flavors:

| Getter       | Returns                                            |
| ------------ | -------------------------------------------------- |
| `view(name)` | Zero-copy view — invalidated on the next WASM call |
| `copy(name)` | Owned copy — safe to keep                          |

Use views in hot paths (renderer, pipeline) and copies when storing
across frames.

### `Box`

```typescript
import { Box, Cell } from "@molcrafts/molvis-stage";

const origin = new Float64Array([0, 0, 0]);
const cubic = new Box(Cell.lengths(new Float64Array([10, 10, 10])), origin, [
  true,
  true,
  true,
]);
const ortho = new Box(Cell.lengths(new Float64Array([10, 20, 30])), origin, [
  true,
  true,
  true,
]);
const triclinic = new Box(Cell.matrix(hMatrix), origin, [true, true, true]);

cubic.free();
```

### `Trajectory`

Multi-frame container. Two construction modes:

```typescript
import { Trajectory, type FrameProvider } from "@molcrafts/molvis-stage";
import { loadTextTrajectory } from "@molcrafts/molvis-stage/io";

// From a text file body (disposes the underlying reader when you call dispose)
const { trajectory, dispose } = loadTextTrajectory(dumpText, "traj.dump");
await app.setTrajectory(trajectory);

// Eager: pre-materialized frames
const traj = new Trajectory([frame0, frame1, frame2]);

// Lazy: FrameProvider (large streams / Zarr)
const provider: FrameProvider = {
  length: frameCount,
  get(index) {
    return trajectory.get(index);
  },
};
const lazy = Trajectory.fromProvider(provider);
```

Prefer `loadFileContent` / `loadFileStream` for ordinary product loads so the
pipeline head stays a proper data source.

### Worker analyses

`snapshotFrameForAnalysis(frame, frameIndex)` copies the optional atom
`mass` column into `masses` and the cell's x/y/z periodic flags into
`boxPbc`. For example, a slab with `[true, true, false]` has no periodic
images across z, even in a tilted cell. Snapshots preserve all six shear
directions using `boxTilts` for the upper triangle of the cell matrix and
`boxLowerTilts` for the lower triangle. Inertia uses unit masses when
`mass` is absent. A snapshot with a cell but no flags defaults to periodic
on all axes.

`runAnalysisOnWorker` transfers the snapshot buffers, including `masses`.
Create a fresh snapshot for each job. The source frame remains usable.
If supplied, `masses` must have one value per atom and `boxPbc` must contain
three booleans. Errors identify the source frame by `frameIndex`.

### Pair distribution and coordination number

The `RDF_ANALYSIS_ID` worker result (`RdfTrajectoryResult`) contains an
`RdfResult` for each frame in `perFrame` and one in `average`. The Compute
panel shows the average in **Data** and exports it as CSV.

| `RdfResult` field       | Meaning                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `r[i]`                  | Bin center in Å for `gr`, `counts`, `density` and the selected series `y`.                            |
| `rUpper[i]`             | Upper edge of bin `i` in Å (`r_upper` in CSV).                                                        |
| `coordinationNumber[i]` | Mean number of B neighbors per A atom through bin `i` (**CN** in Data, `coordination_number` in CSV). |

Read CN at the upper edge nearest the first minimum in g(r) to estimate
first-shell coordination. The running count starts at `rMin`, so a positive
`rMin` excludes closer neighbors. Self histograms count each pair for both
atoms. Cross histograms count each pair once and divide by the size of group A.
CN is independent of the reference volume and is available for `gr`, `pair`
and `density`. Across frames, CN is the mean of the per-frame values and
`counts` is the sum. The CSV preserves full numeric precision.

### Tracking selected atoms in Compute

For a subset, `runAnalysis` follows the selected atoms by their exact uint64
`id` values across row reordering. Each selected ID must occur exactly once
in the entire reference frame and once in each frame used for the calculation.
If the reference is ambiguous, no frame can resolve that selection. Duplicates
of unselected IDs do not affect tracking. Without an ID column, tracking uses
row indices and records a warning.

`resolveTrackedAtomIndices` returns `ok: false` and an `ambiguousKey` for a
duplicate. By default, the trajectory runner skips each affected frame and
records one failure with its source frame number. For the runner's selection,
`AnalysisRunOptions.missingTrackedAtoms: "throw"` stops at the first such frame.
RDF group B reports its own per-frame failures. MSD frame numbers identify
the frames that contributed to the series.

### Trajectory RDF

For a `RDF_ANALYSIS_ID` worker job, omit `params.rMax` to use the smallest
usable cutoff estimated across the selected frames. This keeps the radial
bins aligned as the cell changes. For example, cubic cells of 20, 18 and
22 Å normally share an 8.1 Å cutoff. The result averages g(r) per bin and
sums raw pair counts across frames. Pass `rMax` in Å to skip the estimation
pass or when no usable estimate exceeds `rMin`.

## Commands

### By name

```typescript
await app.execute("scene.seek_frame", { index: 10 });
await app.execute("camera.fit", { view: "+z" });
```

Every command takes a params object checked against its schema. Send
`rpc.describe` (or call `commands.describeAll()`) for the full list with each
command's params as JSON Schema; the groups are `scene.*`, `selection.*`,
`pipeline.*`, `view.*`, `camera.*`, `overlay.*`, `history.*`, `analysis.*`,
`measure.*`, `edit.*`, `snapshot.*`, `state.*` and `rpc.*`. Files go in with
`scene.load_file` (text, or bytes as buffer 0) and out with `scene.export`
(any writable format); `analysis.list` / `analysis.run` run the analyses the
page offers over the evaluated pipeline; `measure.distance|angle|dihedral`
measure as Measure mode does (dihedrals signed as IUPAC does); `edit.*`
deletes atoms and bonds and sets elements and bond orders, each call one undo
step. Plugin commands are reached by their `plugin.<id>.<name>` names. A connected controller hears canvas changes as `event.*`
notifications — selection, mode, frame, status, the pipeline, data sources,
objects, the undo stack and (on request) the camera; `events.list`,
`events.subscribe` and `events.unsubscribe` choose which, per session. The
canvas also asks its controller: `pipeline.add_remote_modifier` appends a
step whose frames go to the controller as `modifier.apply` requests (binary
Frame wire both ways, replies cached per frame and input, a timeout fails the
step). A command's description carries its key `shortcut`
when it has one; `commandForKey(commands, event)` and
`paletteCommands(commands, app)` give the page's keymap and palette.

### Undo

```typescript
await app.commandManager.execute(new SetVisualStyleCommand(app, change));
await app.editPipeline(async (pipeline) => {
  pipeline.addModifier(new SliceModifier());
  await app.applyPipeline({ fullRebuild: true });
});
await app.execute("history.undo"); // or app.commandManager.undo()
```

One history holds every scene edit: canvas edits and drags, pipeline steps
added, removed, reordered, switched or rewired (`app.editPipeline`), param
changes (`SetModifierParamsCommand`), data sources in and out, and the
scene-changing RPC methods. It keeps the last 100 steps; a run of param edits
to the same fields of one step merges into one undo. Loading a scene,
committing it or clearing the pipeline ends the history. Over RPC:
`history.undo` / `history.redo` (Python: `stage.undo()` / `stage.redo()`).

Overlay commands are part of that history. An overlay keeps its id across undo
and redo, but the instance is rebuilt, so look it up again. Restored labels
and marks follow the current canvas position of their atom. For its removal to
be undoable, a custom overlay implements `snapshotForRemoval()`, which returns
a factory that rebuilds it under the same id.

```typescript
const { id } = await app.execute("overlay.mark_atom", {
  anchorAtomId: 7,
  label: { text: "C7" },
});
await app.execute("history.undo");
await app.execute("history.redo");
const restored = app.overlayManager.get(id);
```

`await app.deleteSelected()` removes the live selection of atoms and bonds,
including incident bonds, as one step and clears the active selection. An
empty selection leaves history intact.

`SetAttributeCommand` takes one value for every listed atom or bond, or a map
with a value per id:

```typescript
import { SetAttributeCommand } from "@molcrafts/molvis-stage";

await app.commandManager.execute(
  new SetAttributeCommand(app, {
    type: "atom",
    ids: [0, 1, 2],
    key: "charge",
    value: new Map([
      [0, -0.8],
      [1, 0.4],
      [2, 0.4],
    ]),
  }),
);
```

An unknown target or a non-finite atom coordinate fails the whole edit before
any write.

`app.commandManager.clearHistory()` empties both stacks and emits
`history-change` with `canUndo` and `canRedo` set to `false`. Pending commands
still resolve or reject, but their completion cannot change the new history
or emit another history event. Sketch starts a new history this way when
`loadSketchDocument()` replaces the drawing.

### Labels and arrows

`view.set_atom_labels` [labels all or the selected atoms by
column](../tutorial/representations.md#label-atoms) and returns
`{ shown, omitted }`.

`overlay.add` with `type` `"arrow2d"` or `"arrow3d"` takes `props` with `from`
and `to` in world coordinates, three finite numbers each. Coincident endpoints
draw nothing. `color` accepts case-insensitive `#RGB`, `#RRGGBB` or
`#RRGGBBAA`, whose alpha byte is ignored.

- For `arrow2d`, use a positive `strokeWidth` and a non-negative `headSize`
  multiplier.
- For `arrow3d`, use positive `shaftRadius` and `headRadius` values.
  Both `headRatio` and `opacity` range from 0 to 1 inclusive.

Invalid values throw before the scene changes. `overlay.update` keeps a hidden
arrow hidden.

### Registering a new command

`commands.register({ name, title, description, params, run })`; see
[Extending → Commands](../development/extending.md#commands).

## Pipeline

### `ModifierPipeline`

```typescript
app.pipeline.add(new SliceModifier());
app.pipeline.remove(id);
app.pipeline.move(id, newIndex);
app.pipeline.setEnabled(id, false);
```

Scoped modifiers read `context.currentSelection`. Hide and Delete remap
downstream scopes to the surviving rows with
`SelectionMask.remapAll(masks, indexMap, newCount)`,
where `indexMap` maps old rows to new rows and marks removed rows with −1.
If the scoped producer supplies no mask, the pipeline skips `apply` and calls
the modifier's optional `cleanup(object)` to clear previous output.

### Slice by Miller indices

```typescript
const slice = new SliceModifier();
slice.millerIndices = [1, 1, 0];
slice.offset = 2; // Å from the Cartesian origin
slice.isSlab = true;
slice.slabThickness = 1; // Å, full width
app.pipeline.addModifier(slice);
await app.applyPipeline();
```

Each frame supplies the cell for the unit normal parallel to
`h a* + k b* + l c*`. Validation fails without a cell. Set
`slice.millerIndices = null` to use the Cartesian `slice.normal` again.
Both directions require three finite components with at least one nonzero.
The offset must be finite and the thickness finite and nonnegative. Invalid
assignments throw and leave the previous setting intact.

The first frame with coordinates supplies defaults only for unset distances.
The plane passes through the atom bounds' center by default, and the slab
width defaults to 10% of the bounds' diagonal rounded up to a whole Å.

### Selection expressions

`app.primary.selection.selectByExpression(expr)` evaluates the live scene,
including edits. `ExpressionSelectionModifier` and `SelectModifier` evaluate
their input frame. All three take the
[molrs selection language](../tutorial/pipeline.md#selection-expressions), such
as `charge < 0 and res_name HOH`. An expression that does not parse or names a
missing column throws before the selection changes. A valid expression with no
matches produces an empty set in replace mode.

### Built-in modifiers

| Class                          | Category     | What it does                                               |
| ------------------------------ | ------------ | ---------------------------------------------------------- |
| `DataSourceModifier`           | Data         | Selects which trajectory slice feeds the pipeline.         |
| `ExpressionSelectionModifier`  | Selection    | molrs selection expression (`within 5 of (res_name LIG)`). |
| `ClearSelectionModifier`       | Selection    | Empty selection (OVITO clear; not select-all).             |
| `InvertSelectionModifier`      | Selection    | Complement of current selection.                           |
| `SelectTypeModifier`           | Selection    | Multi-select by `element` / `type` columns.                |
| `ExpandSelectionModifier`      | Selection    | Grow selection by bonds and/or cutoff neighbors.           |
| `SelectOverlappingModifier`    | Selection    | Atoms with a neighbor within cutoff.                       |
| `SliceModifier`                | Modification | Keeps atoms inside a half-space.                           |
| `AffineTransformationModifier` | Modification | x′ = M·x + t; optional cell transform.                     |
| `ReplicateModifier`            | Modification | Tile images along cell vectors.                            |
| `UnwrapTrajectoriesModifier`   | Modification | Remove PBC jumps across frames.                            |
| `SmoothTrajectoryModifier`     | Modification | Sliding-window coordinate average.                         |
| `ComputePropertyModifier`      | Modification | molrs formula (`sqrt(x^2 + y^2)`) → per-atom float column. |
| `FreezePropertyModifier`       | Modification | Freeze a column across frames.                             |
| `EditTypesModifier`            | Modification | Set element/type on selection.                             |

| `HideSelectionModifier` | Modification | Drops selected atoms from the render. |
| `DeleteSelectedModifier` | Modification | Removes selected atoms from the frame. |
| `ColorByPropertyModifier` | Coloring | Maps a column to a color ramp. |
| `ColorByTypeModifier` | Coloring | Categorical color by `element` (OVITO Color by Type). |
| `AssignColorModifier` | Coloring | Fixed color on selected atoms. |
| `SteinhardtOrderModifier` | Structure identification | Writes `steinhardt_q{l}`; optional scene color. |
| `SolidLiquidModifier` | Structure identification | Writes `solid_liquid` / `solid_liquid_n_bonds`; optional color. |
| `DisplacementVectorsModifier` | Analysis | Displacement.X/Y/Z vs reference frame. |
| `ClusterModifier` | Analysis | Writes cluster IDs to `cluster_{slot}` for atoms in its selection scope. |
| `CenterOfMassModifier` | Analysis | Marks each cluster's center of mass. |
| `RadiusOfGyrationModifier` | Analysis | Draws a sphere with the cluster's radius of gyration around its center. |
| `BondColumnRemapModifier` | Modification | Maps dump-local endpoint columns to `atomi`/`atomj`. Loader-attached, not in the Add menu. |
| `MeshOverlayModifier` | Visualization | Imported STL. Not a data source; not user-addable (`loadMeshOverlay`). |
| `ComputeBondsModifier` | Visualization | Create bonds (perceive topology). |
| `DrawBondModifier` | Visualization | **Bonds** visual element (user-addable). |
| `DrawBoxModifier` | Visualization | **Simulation cell** (user-addable). |
| `HideSelectionModifier` | Selection | Hide atoms in the current selection. |

Both cluster modifiers use `computeClusterMaskProperties(frame, mask, params)`
from `@molcrafts/molvis-stage`. Pass one cluster ID per atom in an `Int32Array`.
Negative IDs are ignored. Each cluster uses minimum images relative to its
first atom along periodic axes. Weights come from `params.masses`, the
`mass` column, or unit masses, in that order. A cluster with zero total mass
uses its geometric center.

`await displacement.apply(frame, context)` on a `DisplacementVectorsModifier`
loads the trajectory frame selected by `setReferenceFrame(index)` (default 0).
In a pipeline, `context.upstreamAt(index)` supplies the reference with the
preceding steps applied.
The returned columns follow current atom order, matched by `id` or by row when
both frames lack IDs. An unavailable or incompatible reference rejects the
operation with the reference index and reason.

Auto-attach visual elements (`Particles`, `Cartoon`, `Isosurface`) and
`TransparentSelectionModifier` remain registered for load / programmatic use
but are not listed in the Add-modifier menu.

`SmoothTrajectoryModifier.setWindowHalf(n)` includes up to `n` neighbors on
each side of the current frame (default 1, zero passes through). Use
`await modifier.apply(input, context)` because uncached frames load
asynchronously. An incompatible or unreadable frame raises an error with
its zero-based index. See [Smooth trajectory](../tutorial/pipeline.md#smooth-trajectory)
for atom matching and endpoint behavior.

### `FreezePropertyModifier`

Freeze a column from a zero-based trajectory frame. The default reference
is frame 0, even if playback starts elsewhere.

```typescript
const freeze = new FreezePropertyModifier();
freeze.setColumn("charge");
freeze.setReferenceFrame(10);
app.pipeline.addModifier(freeze);
```

In a pipeline, Freeze reads the reference after the preceding transforms.
For example, place Compute property before Freeze to keep a calculated column.
Nulls follow the same atom IDs as values. The frozen column also retains
its declared precision and reference target.

The modifier reads the reference through `context.upstreamAt(index)` without
moving the playhead and copies the column once per reference.

If both frames have atom `id` columns, current atoms may be in any order or
form a subset of the reference. Duplicate IDs and IDs missing from the
reference are errors. Otherwise rows must match in count and order. A missing
reference column or an index outside the indexed trajectory is an error.

### Clustering a selection

`computeClusters(frame, { mode: "bonds", selectedIndices: [0, 2] })` uses
zero-based atom rows. In both `bonds` and `cutoff` modes, unselected atoms
cannot connect clusters. For a chain 0–1–2, selecting just the ends gives
`clusterIdx` of `[0, -1, 1]`. In cutoff mode, `minClusterSize` counts only
selected atoms in each connected component.

Omit `selectedIndices` to include all rows. Duplicate and invalid indices
are ignored. An empty array gives zero clusters and `-1` for every row.
`ClusterModifier` applies the same rules to its `selectionScopeId`.

`ComputePropertyModifier` writes a float column named `Compute` by default.
Use `setExpression("x^2 + y^2 + z^2")` and `setOutputColumn("r2")`
to compute squared distances from the origin. `validate` rejects a formula the
frame cannot answer, and the output names `x`, `y`, `z`, `id` and `element`
(also `xu`, `yu`, `zu` where those supply the coordinates).

### Color by Property

Set `ColorByPropertyModifier.colorMap` to any name returned by
`listContinuousColorMaps()`. The default is `viridis`. Unknown names, categorical
palettes and element lookups throw and leave the previous choice in place.

```typescript
import { ColorByPropertyModifier } from "@molcrafts/molvis-stage";

const color = new ColorByPropertyModifier();
color.columnName = "charge";
color.range = { min: -1, max: 1 };
color.colorMap = "blue-white-red";
color.reverse = true; // red at −1, white at zero, blue at +1
```

With `range = null`, the ramp spans the finite values in each frame, including
unsigned 32-bit properties. Call `color.inspect(frame)` to read `color.detectedRange`
(`null` if there are no finite values). NaN and infinities appear gray.
Strings and numeric columns with `categorical = true` use the categorical theme.
The output preserves other blocks, the simulation cell and frame metadata.

### `UnwrapTrajectoriesModifier`

Use `await modifier.apply(frame, context)` with the destination frame and its
index. The modifier follows `atoms.id` across row reordering, or uses stable
row order if all frames lack IDs. It reads skipped frames sequentially and
replays from frame zero for backward seeks. A failed read, unusable cell,
invalid coordinates or change in atom count or identity rejects the call
with the frame index. Use `setMoleculeAware(false)` to follow individual
atoms without joining bonded components.

Replay applies upstream data transformations, including manual cells and
atom filters, without drawing the skipped frames. Extend trajectories use
the pair `(source_id, id)` to distinguish atoms across files. A broadcast
topology can provide the cell, but missing samples in a coordinate source
stop unwrapping even if the topology also contains positions.

### `ModifierRegistry`

```typescript
import { BaseModifier, ModifierRegistry } from "@molcrafts/molvis-stage";

class MyModifier extends BaseModifier {
  // Stable type id: what saved projects record. Never change it; change
  // the display name instead.
  static readonly TYPE = "my-modifier";
  readonly schema = {
    params: { width: { kind: "number", label: "Width", default: 1 } },
    io: { reads: ["atoms.*"], writes: [], produces: [] },
  };
  // …
}

ModifierRegistry.register({
  type: MyModifier.TYPE,
  name: "My modifier", // display name: Add menu, RPC, state-sync
  category: "Modification",
  factory: () => new MyModifier("my-1", "My modifier", new Set()),
  userAddable: true, // false: kept for load / RPC, out of the Add menu
});

ModifierRegistry.byType("my-modifier"); // what project load uses
ModifierRegistry.byName("My modifier"); // what RPC `pipeline.add_modifier` uses
ModifierRegistry.types(); // one entry per type
ModifierRegistry.getUserAddableModifiers(); // only those in the Add menu
ModifierRegistry.unregister("my-modifier");
```

A modifier reports its type as `typeId`, read from its own class's
`static TYPE` (a subclass without one throws rather than saving as its
parent). A
display name belongs to one type: registering another type under it throws.

`category` is required and must be one of `MODIFIER_CATEGORIES`: `"Selection"`,
`"Modification"`, `"Coloring"`, `"Structure identification"`, `"Visualization"`,
`"Analysis"`. Omitting it registers the modifier with no category, and it will
not appear in the Add-modifier menu.

## Readers and writers

I/O lives on the `@molcrafts/molvis-stage/io` subpath (and
`@molcrafts/molvis-stage/io/formats` for the format registry).

### File ingress

```typescript
import {
  loadFileContent,
  loadFileStream,
  loadTextTrajectory,
  readFrames,
  inferFormatFromFilename,
  writeFrame,
} from "@molcrafts/molvis-stage/io";

// Install into the live scene (pipeline + data source)
await loadFileContent(app, content, "a.pdb");
// mode: "replace" | "augment" | "extend"

// Parse without mounting
const frames = readFrames(content, "a.pdb");
const format = inferFormatFromFilename("a.pdb"); // "pdb"

// Serialize
const payload = writeFrame(frame, { filename: "out.pdb" });
const xyz = writeFrame(frame, { format: "xyz" }).content;
```

### AMBER topology and restart

`loadTextTrajectory` reads an AMBER topology (`.prmtop`, `.parm7`) or ASCII
restart (`.inpcrd`, `.rst7`) as one frame. Both formats are read-only. The
topology supplies atoms and connectivity without coordinates. To display the
system, add a restart with the same atom count and order. It supplies the
coordinates and the box when present. Binary NetCDF restarts are unsupported.

```typescript
await loadFileContent(app, topologyText, "water.prmtop");
await loadFileContent(app, restartText, "water.rst7", "inpcrd", "augment");
```

### XCrySDen XSF

`loadTextTrajectory(text, "sample.xsf")` reads one structure. Each atom
row in `PRIMCOORD` starts with an atomic number followed by Cartesian
coordinates in ångströms. A `CRYSTAL` file supplies its periodic cell
through `PRIMVEC`. A `MOLECULE` file has no cell. The reader does not
support `ATOMS` sections or volumetric grids.

`writeFrame(frame, { format: "xsf" }).content` returns XSF text.

In `"replace"` mode, MolVis reads the first frame and resolves any bond
column mapping before replacing the scene. Returning `null` from
`pickBondMapping` rejects the load with `BondMappingCancelledError` and keeps
the current source available. If a stream or mrec open fails or is cancelled,
`length-changed` reports the current trajectory's indexed frame count, total
length (possibly `null`), and indexing status again.

For gzip input, keep the `.gz` suffix and pass compressed bytes to
`loadFileContent` even for text formats. `inferFormatFromFilename` uses the
inner filename, so `run.lammpstrj.gz` resolves to `lammps-dump`. Pass the
format explicitly if the filename only ends in `.gz`.

```typescript
await loadFileContent(app, new Uint8Array(await file.arrayBuffer()), file.name);
```

Gzip requires the platform's `DecompressionStream`. Use whole-file loading
for compressed input. The trajectory size limit applies to the expanded bytes.
An invalid gzip archive raises an error naming the file and leaves the scene intact.

### Large trajectories

```typescript
// Stream from a Blob (worker indexes byte ranges; never one giant string)
await loadFileStream(app, fileBlob, "traj.dump", "lammps-dump", {
  onProgress: (p) => console.log(p),
});

// Or materialize a Trajectory from a text body
const { trajectory, dispose } = loadTextTrajectory(dumpText, "traj.dump");
await app.setTrajectory(trajectory);
// later: dispose();
```

### Registering a file format

File formats are registries. The built-in formats register through the same
calls, and the open dialog's accept list, drop inference, the format picker,
the Export dialog, `scene.load_file` and `scene.export` read them when they
run, so a registered format is usable at once.

```typescript
import {
  registerFormatReader,
  registerFormatWriter,
  SingleFrameReader,
} from "@molcrafts/molvis-stage/io";

const disposeReader = registerFormatReader(
  {
    format: "toy",
    label: "Toy coords",
    description: "One `element x y z` line per atom (.toy)",
    extensions: ["toy"], // lowercase, undotted, not claimed by another format
    payload: "text", // "binary" readers receive a Uint8Array
    streaming: "eager-only",
    ingest: "structure",
  },
  {
    payload: "text",
    open: (content) => new SingleFrameReader(parseToy(content)),
  },
);
const disposeWriter = registerFormatWriter("toy", {
  write: (frame) => serializeToy(frame), // string for text, Uint8Array for binary
});
```

A reader's `open` returns any `MultiFrameReader` (`len`, `readFrame`, `free`).
Each call refuses a duplicate id and returns a function that unregisters the
entry. Plugin formats are eager-only: the streaming worker runs molrs streams
alone. `listFileFormats()` and `writableFormats()` return the live lists;
`registerFileFormat` (from `/io/formats`) adds a descriptor alone.

### Export a trajectory

Use `writeTrajectory` from `@molcrafts/molvis-stage/io` to export the frames
stored in a fully indexed `Trajectory`. The playhead stays in place. The writer
reads one frame at a time, including from async providers, and returns the
complete text in memory.

```typescript
import { writeTrajectory } from "@molcrafts/molvis-stage/io";

const xyz = await writeTrajectory(trajectory); // all frames, trajectory.xyz
const { content, mime, suggestedName } = await writeTrajectory(trajectory, {
  filename: "sample.dump",
  first: 1,
  last: 5,
  stride: 2, // frames 1, 3, 5
});
```

Set `format` to `"xyz"` or `"lammps-dump"`, or let the filename select it.
XYZ requires element symbols or atomic numbers. LAMMPS dump requires a box.
Use XYZ for rotated cells. Dump export accepts axis-aligned and restricted
triclinic cells. Both formats write a dot for blank optional atom fields.

Both bounds are zero-based and inclusive. Invalid ranges and nonpositive or
fractional strides reject before reading. Pass `signal: controller.signal` to
cancel between frames. A failed read or write rejects with the original
frame index and returns no partial file.

With `loadTextTrajectory` and `loadBinaryTrajectory`, you can keep a `Frame`
while reading other steps, even after it leaves the reader cache. Get a fresh
`frame.get("atoms")` for each read. Once the scene has switched trajectories
and all consumers have finished, call the returned `dispose()`. Repeated calls
are safe. Further reads from the disposed reader throw an error.

### mrec stores

An `*.mrec` store is a Zarr-v3 directory — or its packed single-file form,
`*.mrec.zip` (stored entries) — that molrs opens as a trajectory. `mrec` is
the product name; `zarr` is only the on-disk encoding. `mrec` is deliberately
not a `FileFormat` — hosts recognise the store folder / archive
(`mrecStoreRootPath`, `isMrecZipPath` in `@molcrafts/molvis-stage/io/formats`)
and hand it to the store ingress; they never route its bytes to a
per-extension parser.

`loadMrecSource` is that ingress. When Workers exist the molrs
`MrecReader` runs inside the trajectory worker and only the byte ranges a
frame touches ever cross into wasm; otherwise the store opens on the main
thread. Either way it lands in the pipeline's single ingress.

```typescript
import {
  loadFileContent,
  loadMrecSource,
  type MrecDirectorySource,
  type MrecStoreInput,
} from "@molcrafts/molvis-stage/io";

// Whole store already in memory (path → bytes, or base64 on old transports):
await loadFileContent(app, fileMap, "dataset.mrec");
// …or the same shape spelled as a store input:
await loadMrecSource(app, { kind: "files", files }, "dataset.mrec");

// Browser File handles of the store directory (showDirectoryPicker / a
// dropped folder) — the lazy door: nothing but touched chunks leaves disk.
const tree: MrecStoreInput = { kind: "file-tree", files: keyToFile };
await loadMrecSource(app, tree, "dataset.mrec");

// A packed archive is one File / Blob.
await loadMrecSource(app, { kind: "zip", blob: zipFile }, "dataset.mrec.zip");

// Hosts that can list/read a directory (molexp workspace.fs, vscode.workspace.fs)
// hand an MrecDirectorySource; it is walked into memory first.
const source: MrecDirectorySource = { list, read };
await loadMrecSource(app, source, "dataset.mrec");
```

Frames of an mrec trajectory expose the store's per-block update ids through
`Trajectory.sectionUpdates(index)`; the playback classifier uses them to keep a
position-only redraw whenever no topology block changed.

### STL meshes

An `*.stl` triangle mesh is scene _geometry_, not scene data: it carries no
atoms, no cell and no frames, so — like `mrec`, and for the opposite reason —
it is deliberately not a `FileFormat`. Hosts recognise it with `isStlPath`
(`@molcrafts/molvis-stage/io/formats`) and hand the bytes to `loadMeshOverlay`;
they never route them to a `Frame` reader.

molrs owns the parse (`molrs::io::mesh::stl` → `readSTL` in wasm, reached
through `@molcrafts/molvis-core/molrs`'s `readStlMesh`) — the same reader
molpack's `StlRegion` uses, so the container a packing run was confined to and
the container molvis draws are read by one implementation. The wasm `Mesh`
never escapes the gateway: its arrays are copied out and it is freed before
`readStlMesh` returns, so a mesh costs one decode and no live handle. That is
affordable because it happens once per file — a _computed_ surface (marching
cubes, molecular surface) is re-derived every pipeline pass and stays in JS.

The load is additive and has no `LoadMode`: the mesh becomes a `Mesh`
(`MeshOverlayModifier`) plus the `Draw surface` companion the pipeline pairs
with every geometry producer, and never a `DataSource`. Because its triangles
come from the file rather than from the frame, every pipeline pass republishes
the same geometry — the mesh stands still while the trajectory plays inside it,
and seeking or stacking a topology file on top leaves it alone.

```typescript
import { loadMeshOverlay } from "@molcrafts/molvis-stage/io";

await loadMeshOverlay(app, new Uint8Array(await file.arrayBuffer()), file.name);
```

Both STL shapes are accepted: a length-matched binary file (`84 + 50n` bytes)
first, otherwise ASCII starting with `solid`. Normals are computed from each
facet's winding — the recorded facet normal is ignored, since writers
(molpack's included) routinely emit `0 0 0`. Appearance — colour, opacity,
`solid`/`mesh`/`contour`/`dot` finish — belongs to the paired `Draw surface`,
so restyling never re-reads the file.

Geometry is not written into a saved project: a restored `Mesh` row remembers
the file it came from and paints nothing until that file is opened again.

## Canonical column names

Blocks use molpy / molrs names. Format readers normalize aliases on the way in.

| Block       | Columns                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| `atoms`     | `element`, `type`, `id`, `x`/`y`/`z`, `vx`/`vy`/`vz`, `charge`, `mass`, `mol_id`, `res_id`, `res_name` |
| `bonds`     | `atomi`, `atomj`, `type`, `order`                                                                      |
| `angles`    | `atomi`, `atomj`, `atomk`, `type`                                                                      |
| `dihedrals` | `atomi`, `atomj`, `atomk`, `atoml`, `type`                                                             |

In **Compute → Domain analysis** (`locality.voronoi_domain_analysis`),
**Label cells by** (`label_by`) selects `element` (default), `mol_id`, or `type`.
A missing column fails that frame and the error lists the available label
columns. If no frame succeeds, `runAnalysis` reports the label error.

Stage's `atomLabels(frame, preferred)` requires the named column. Omitting
`preferred` tries `element`, `mol_id`, then `type`. Labels must be non-negative
integers or strings. Each distinct string gets an ID starting at zero in
first-seen order.

## Constants

| Name                                        | Value                   | Meaning                                    |
| ------------------------------------------- | ----------------------- | ------------------------------------------ |
| `MOLVIS_VERSION`                            | Current package version | Version exported by the installed package. |
| `DEFAULT_CONFIG` / `defaultMolvisConfig`    | `MolvisConfig`          | Default config object.                     |
| `DEFAULT_SETTING` / `defaultMolvisSettings` | `MolvisSetting`         | Default settings object.                   |

## Runtime notes

- **Single scene path** — open / reset is an empty pipeline plus a length-1
  empty trajectory. File load, sketch commit, and box ops stay on
  `DataSource(s) → compose → transforms → draws` when sources exist.
- **Manual `DrawBoxModifier`** writes the user-defined cell onto `frame.box`
  (frame data, not only a wireframe). Geometry transforms run before Draw
  modifiers so the visual sees transformed positions. Its **Wrap** switch
  sets pipeline `wrapEnabled` (post-compose `Box.wrap` on atom columns;
  edge bonds use draw-time MI).
- **`DataSourceModifier`** visibility toggles are UI state only — the
  modifier always passes data through.
- **Canvas selection is SceneIndex** — pick / fence / live selection resolve
  against the rendered index, not a ghost of the trajectory HEAD.
- **Thin-instance buffers** — the `Artist` owns singleton meshes for atoms
  and bonds. A `changeKind: "position"` pipeline pass updates buffer data
  only; `changeKind: "full"` rebuilds the scene.
