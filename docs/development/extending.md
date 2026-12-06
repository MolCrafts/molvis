# Extending MolVis

This page shows how to add your own behavior without forking the core.

> **Runtime plugins (page):** end users can load third-party ESM plugins from
> GitHub without rebuilding MolVis. See [plugins.md](./plugins.md) and the
> official template
> [MolCrafts/molvis-plugin-template](https://github.com/MolCrafts/molvis-plugin-template).

Most compile-time extensions fall into one of four buckets:

| I want to… | Add a… |
|---|---|
| transform frame data before render (hide atoms, recolor, slice) | **Modifier** |
| make an action undoable (a new menu item, a button) | **Command** |
| introduce a new interaction paradigm (like Measure, but for X) | **Mode** |
| draw something new on the canvas (arrows, forces, labels) | **Artist** plugin |

Pick the lowest layer that fits — a *modifier* is cheaper and safer
than a *mode*, and a *command* composes better than direct mutation.

## Modifiers

A `Modifier` is a pure function `(frame, context) → frame`. It never
mutates the input; it returns a new `Frame` derived from it. Extend
`BaseModifier` and declare a `schema`: its parameters and what the step
reads, writes and produces.

```typescript
import {
  BaseModifier,
  Frame,
  ModifierCapability,
  type ModifierSchema,
  type PipelineContext,
} from "@molcrafts/molvis-stage";

export class ScaleXModifier extends BaseModifier {
  factor = 1;

  constructor(id = "scale-x") {
    super(id, "Scale X", new Set([ModifierCapability.TransformsData]));
  }

  readonly schema: ModifierSchema = {
    params: {
      factor: {
        kind: "number",
        label: "Factor",
        description: "Multiplies every x coordinate",
        default: 1,
        min: 0,
        minExclusive: true,
      },
    },
    io: { reads: ["atoms.x"], writes: ["atoms.x"], produces: [] },
  };

  apply(frame: Frame, _ctx: PipelineContext): Frame {
    const x = frame.get("atoms").copy("x") as Float64Array;
    for (let i = 0; i < x.length; i++) x[i] *= this.factor;

    // `Frame.set` stores a deep copy, so `next` never aliases the input.
    const next = new Frame();
    for (const name of frame.keys()) next.set(name, frame.get(name));
    next.box = frame.box;
    next.get("atoms").set("x", x);
    return next;
  }
}
```

The schema is the one contract for the step's parameters:

- `params()` reads each declared field from the same-named property, and
  `setParams(patch)` validates the patch and assigns it. RPC
  `pipeline.set_params` calls `setParams`; a bad value throws a
  `ParamError` that lists every problem, and the step keeps its old values.
- A project saves `params()` and loads with `restoreParams(saved)`, which
  keeps the default for each bad field and reports it instead of failing.
- The pipeline panel draws a form from the schema when the step has no
  hand-written panel.
- Kinds: `number`, `boolean`, `enum`, `string`, `expression` (parsed as a
  selection), `element`, `color`, `vector3`, `list`, `record`. Number,
  string, element and color fields take `nullable: true` for "none" or
  "automatic".
- Override `checkParams` for rules across fields (`min` ≤ `max`), and
  `params()` / `assignParams` when the state is not stored as one property
  per field.
- The pipeline reuses a step's last result while its input frame, scope,
  `params()` and frame index are unchanged, so everything that affects the
  result must be a parameter. A step that colours by the categorical theme
  lists `STYLE_CATEGORICAL` in `io.reads`; a selection producer is also
  rerun when the selections its `$name` references can read change.
- A step that reads other frames (a smoothing window, a reference frame)
  calls `await context.upstreamAt(k)`, which evaluates the steps before it at
  frame k. Copy coordinate views out of a frame before the next `await`: an
  evaluation can grow WASM memory and detach them.
- A number published under `context.outputs.attributes` as `<step id>.<name>`
  can be plotted over the timeline from the step's properties.

Register it at startup:

```typescript
import { ModifierRegistry } from "@molcrafts/molvis-stage";

// register(name, category, factory, options?) — category is required.
ModifierRegistry.register("scale-x", "Modification", () => new ScaleXModifier());
```

Now it shows up in the pipeline's *Add modifier* menu. Pass
`{ userAddable: false }` as the fourth argument to keep a modifier resolvable
by load / RPC paths while omitting it from that menu.

The registry `category` field is the OVITO key; the menu displays one-word nouns
(`Coloring` → Color, `Structure identification` → Structure). Wrap PBC
is a pipeline flag under Modification, not a registerable modifier.

- `Selection` — Expression select, Invert, Expand, Select type, …
- `Modification` — Slice, Affine, Replicate, Compute property, …
- `Coloring` — Color by property, Color by type, Assign color
- `Structure identification` — Steinhardt, Solid–liquid (molrs); CNA/PTM later
- `Visualization` — Bonds, Simulation cell, isosurface, surface mesh, polyhedra, …
- `Analysis` — Displacement vectors (scene-feeding property compute)

**Iron law:** chart-only RDF/MSD/… stay in the **left Analysis panel**
(`molrsComputeCatalog`), not the Add menu. Pure visual auto-attach elements
(Particles, Cartoon) use `{ userAddable: false }`.

Analysis-nature / mesh-building modifiers register `usesLeftConfig: true` so
**adding or selecting** them opens the left panel with `surface="compute"`
(algorithm params). The pipeline bottom pane gets `surface="draw"` (appearance
only). Pure Analysis catalog tools that can paint the scene should offer a
button to add a right-side pipeline modifier (e.g. Color by Property).

### Important rules

- **Never mutate the input frame.** Clone first, or compute a new block
  buffer and write it to a fresh frame.
- **Free what you allocate.** WASM `Frame`, `Block`, and `Box` objects
  are manually managed; the pipeline's orchestrator frees intermediate
  frames, so a modifier only needs to worry about its own temporaries.
- **Don't touch the scene.** Modifiers run in the pipeline; scene
  updates happen downstream in the `Artist`. Reading from
  `ctx.sceneIndex` to inform a decision is fine; writing to it is not.

## Commands

Two pieces, kept apart:

- A `Command<T>` class (`do()` / `undo()`) is an undoable user edit. Run it
  through `app.commandManager.execute(new SomeCommand(app, args))` to put it
  on the undo stack. `undo()` must itself reverse the edit (returning an
  inverse command does nothing). Optional members: `mergeWith(next)` folds a
  following step into this one, `isEmpty()` keeps a no-op out of the history,
  and `discard()` frees what the step kept alive once it leaves the history.
  A change to the pipeline list goes through `app.editPipeline(edit)`, which
  records the list before and after.
- The registry `commands` holds everything a caller can do by name — over
  RPC, through `app.execute`, from a plugin. Each entry is a `CommandSpec`:
  a dotted name (`group.verb`), a title, a description, a params schema with
  the same kinds a modifier declares, and `run`. The registry checks params
  before `run` (defaults filled; an unknown, missing `required` or ill-typed
  field throws a `ParamError` naming each), and `rpc.describe` publishes
  every command's params as JSON Schema.

```typescript
import { commands } from "@molcrafts/molvis-stage";

commands.register({
  name: "camera.spin",
  title: "Spin camera",
  description: "Rotate the orbit camera about the vertical axis",
  params: {
    angle: { kind: "number", label: "Angle", default: Math.PI / 4, unit: "rad" },
  },
  run: (app, { angle }) => {
    app.world.camera.alpha += angle as number;
    app.world.renderOnce();
  },
});

await app.execute("camera.spin", { angle: Math.PI / 2 });
```

The built-in commands live in `stage/src/commands/catalog/`, one module per
group (`scene`, `io`, `selection`, `pipeline`, `view`, `camera`, `overlay`,
`history`, `analysis`, `measure`, `edit`). A command that fails on the caller's input throws `ParamError`,
which RPC answers as invalid params.

Three optional fields put a command on the page's surfaces, so nothing is
wired twice:

- `shortcut: "Mod+Shift+Z"` binds a key chord (`Mod` is Command on macOS,
  Ctrl elsewhere). The page runs the bound command from anywhere outside a
  text field, and the shortcuts dialog lists it.
- `palette: true` lists it in the command palette, which runs it with no
  params — so a palette command may not take a `required` param.
- `available(app)` says whether it can run now; the palette shows it
  disabled and its shortcut does nothing while it returns false.

After adding or changing a command, run `npm run gen:python-commands` to
regenerate the Python bindings (`python/src/molvis/commands/registry.json`);
Python checks every request against them before sending.

### `changeKind`: buffer update vs full rebuild

A single gotcha worth calling out: there are two ways to refresh the
scene, and they do **different** things. You do not choose between them
by picking a command — `frameUpdateKind` (`system/trajectory.ts`, molrs
`frameChange`) compares the incoming frame against the last
rendered one and threads the verdict through `PipelineContext.changeKind`,
which the Draw modifiers read. The comparison itself (box, atom count,
species, bonds, molpack's origin-placeholder occupancy) is molrs
`frameChange`, or `frameChangeByRevision` when the store's section update ids
say which blocks changed.

- **`changeKind: "full"`** — full rebuild. Clears `SceneIndex`, re-creates
  `ImpostorState` buffers, then renders from scratch. Chosen when the
  topology (box, atom count, bond count, species) changes.
- **`changeKind: "position"`** — buffer-only update. Writes new positions
  into existing `ImpostorState` buffers. Chosen when only coordinates
  change between frames of a trajectory.

A `"position"` pass **must never** call `sceneIndex.registerFrame()` —
that would re-create the buffers and flicker the canvas. Pass
`applyPipeline({ changeKind: "full" })` explicitly to force a rebuild.

## Modes

A `Mode` owns the interaction style for one phase of work. It
implements `start()` / `finish()` and typically subscribes to pointer
events.

```typescript
import type { Mode, ModeContext } from "@molcrafts/molvis-stage";

export class HighlightMode implements Mode {
  readonly type = "highlight";

  start(ctx: ModeContext) {
    ctx.world.canvas.addEventListener("pointermove", this.onMove);
  }

  finish(ctx: ModeContext) {
    ctx.world.canvas.removeEventListener("pointermove", this.onMove);
  }

  private onMove = (ev: PointerEvent) => { /* … */ };
}

// register during app init
app.modeManager.register(new HighlightMode());
app.setMode("highlight");
```

Modes are mutually exclusive — entering one calls `finish()` on the
previous one first. Keep heavyweight state inside the mode object so
leaving and re-entering is cheap.

## Overlays

The `Artist` owns GPU resources for atoms and bonds. To draw something
outside the atom/bond contract — arrows for forces, cages for clusters,
labels — add an **overlay** to `app.overlayManager`. Built-in overlays are
created through a static factory and own their BabylonJS meshes:

```typescript
import { Arrow3DOverlay } from "@molcrafts/molvis-stage";

const arrow = app.overlayManager.add(
  Arrow3DOverlay.create(app.scene, { from: [0, 0, 0], to: [0, 0, 2] }),
);
app.overlayManager.setVisible(arrow.id, false);
app.overlayManager.remove(arrow.id); // calls arrow.dispose()
```

A custom overlay implements the `Overlay` interface: a stable `id`, a
`type` tag, a `visible` flag and `dispose()`, which releases its meshes.
Implement `updateScreenPositions()` only for screen-space elements; the
manager calls it once per rendered frame. An overlay that follows an
atom also implements `AtomAnchored`: after every rendered frame the app
reads `getAnchorAtomId()` and calls `syncToAtomPosition(x, y, z)` with
that atom's canvas position.

```typescript
import type { AtomAnchored, Overlay } from "@molcrafts/molvis-stage";

class ComMarker implements Overlay, AtomAnchored {
  readonly type = "com-marker";
  visible = true;
  constructor(readonly id: string, private atomId: number /* , mesh … */) {}
  getAnchorAtomId() { return this.atomId; }
  syncToAtomPosition(x: number, y: number, z: number) { /* move mesh */ }
  dispose() { /* mesh.dispose() */ }
}

app.overlayManager.add(new ComMarker("com", 0));
```

Overlays never go through `ImpostorState` and are not part of the
pipeline. Adding through `overlayManager.add` (or the `overlay.add` command,
which RPC calls use) is not undoable. For an undoable add of a
built-in kind (`arrow3d`, `arrow2d`, `text_label`, `vector_field`), run the
command through the command manager:

```typescript
import { AddOverlayCommand } from "@molcrafts/molvis-stage";

await app.commandManager.execute(
  new AddOverlayCommand(app, { type: "arrow3d", from: [0, 0, 0], to: [0, 0, 2] }),
);
```

## Checklist for a new feature

1. Can I implement it as a pipeline **modifier**? If yes — stop there.
2. If it needs history / undo, wrap the behavior in a **command**.
3. If it needs its own click / drag semantics, introduce a **mode**.
4. If it needs new geometry on the canvas, register an **overlay**.
5. Add a **test**. Mock `SceneIndex` for modifier tests; the command
   test harness is part of `@molcrafts/molvis-stage` and runs with
   `rstest`.
6. If it has user-visible controls, add them to the host application
   (the web viewer, the VSCode extension, or your own frontend).
