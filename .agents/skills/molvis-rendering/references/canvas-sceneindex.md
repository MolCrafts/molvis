# Canvas identity and SceneIndex

Canvas interaction resolves what is actually drawn. A selected ID missing from
SceneIndex is an error; do not substitute a similarly numbered HEAD row.

| Layer                 | Truth                                         | Uses                                           |
| --------------------- | --------------------------------------------- | ---------------------------------------------- |
| Canvas                | SceneIndex meta/mesh registries               | Pick, hover, fence, drag, measure, highlight   |
| Live selection        | SceneIndex logical IDs in SelectionManager    | Click, fence, live expressions, selected meta  |
| Pipeline              | Composed Frame and `outputs.selections` masks | Select/Hide/Color/Delete modifiers, analysis   |
| Reverse lookup/export | Scene ID → Frame row, or materialized scene   | Residue columns, selected export, saving edits |

## Objects, picking and selection

- Every `MolecularObject` has its own SceneIndex, SelectionManager and
  Highlighter; an atom's scene-wide identity is `AtomRef { objectId, atomId }`.
  `MolecularScene.select` / `selectedAtoms` speak `AtomRef`s.
- A picking texel is one 32-bit id, `base + gl_InstanceID + 1` (0 = no hit):
  `PickLayers` gives every visible object's atom and bond mesh a contiguous
  id range per pass (`base` reaches the shader as two 16-bit float uniforms,
  `uPickBaseHi/Lo`, under `#define PICKING`), so a hit carries its `object`,
  mesh and render slot. No instance buffer carries pick ids: a render slot
  is the draw's instance index. Ribbon hits resolve the object from the
  mesh's ancestor `root`.
- Impostor meshes carry no instance matrix: atoms are `instanceData` (centre,
  radius), `instanceColor`, `instanceStyle` (12 floats); bonds add
  `instanceData0/1`, `instanceColor0/1`, `instanceSplit`. The draw count is
  `mesh.forcedInstanceCount` (never `thinInstanceCount`, which derives from
  a matrix buffer). `ImpostorState` keeps an eighth of headroom over the
  frame, and its GPU buffers persist at that capacity: `uploadBuffer`
  updates them in place and recreates one only after its array grew.
  Full builds come from `buildAtomInstances` / `buildBondInstances`, which
  hand large layers to the compute worker; position-only frames rewrite and
  upload just `instanceData` (atoms) or `instanceData0/1` (bonds).
- A layer above `CHUNK_INSTANCES` (16 384) draws through
  `ImpostorChunks` (`artist/impostor_chunks.ts`): the layer mesh keeps its
  buffers but gets layer mask 0, and child meshes, one per slot range, read
  those same GPU buffers at an offset, each with its own bounds, so Babylon
  frustum-culls them. Chunks are drawn front to back (a fractional
  `alphaIndex` above the layer's), and one whose atoms project under
  `FAR_LOD_PIXELS` draws with the `*_far` material (`#define FAR_LOD`: no
  `gl_FragDepth`, outline or specular). Atom slots of such a layer follow a
  Morton order (`spatialOrder` in `fillAtomInstances`), so slot ≠ row: always
  go through `getIndex` / `getIdByIndex`, never index a buffer by row.
  `ImpostorState` keeps a one-to-one frame map as a typed inverse, never as
  per-atom `Map`s. The picker renders the chunks with base = layer base +
  chunk offset, written to the bound effect on bind (`bindPickUniforms`) —
  a stored `setFloat` would reach the next mesh.
- Highlight edits upload only the changed instances (`instanceRuns` +
  `uploadInstanceRuns` in `artist/instance_runs.ts`: contiguous runs via
  `thinInstancePartialBufferUpdate`, one spanning range past 32 runs).
- Select mode acts on the hit's object (a replace clears the others); Edit,
  Manipulate, Measure and View treat hits on non-primary objects as empty.
  The active named region belongs to the primary object.
- `object.selections` (`NamedSelections`) are the object's named selections:
  an expression (molrs language, may use `$earlier_name`) or a fixed list
  of atom identities. Expression steps (`namesFor`) and layers resolve
  `$name` on the frame they evaluate, so rows shifted upstream still name
  the same atoms; a pass's own producer masks win on a shared name.
- Cross-object queries go through the scene in world space:
  `scene.atomsNear(of, around, cutoff)` gives the identities of `of`'s drawn
  atoms near any of `around`'s (each object's transform applied) — e.g. a
  protein pocket around a ligand object, stored as an atom-list selection. `object.renameSelection` follows every reference;
  removing a referenced selection throws. Projects save the primary's list
  as `selections`.

## Selection and export

- Canvas pick/fence updates live SelectionManager immediately and persists
  the active manual producer through `writeLiveSelectionToActive`.
- Pipeline producers write `outputs.selections`; they do not overwrite live selection
  arbitrarily. A full rebuild projects the active producer using
  `syncHighlightFromActive`. Returning to Select restores its highlight.
- Pushing live selection into the pipeline saves a dirty scene first
  (`writeLiveSelectionToActive` → `commitScene`), remaps IDs through dense
  reindexing, then creates the selection modifier.
- Dirty or out-of-HEAD selected exports materialize from SceneIndex with ID
  remaps. A clean dense HEAD can use its Frame to retain extra columns.
- Anchored overlays follow SceneIndex positions. Residue labels and ribbon
  expansion may read Frame columns only for IDs present on the canvas.
- `selectFromFrame` is a pipeline expression API; live `selectByExpression`
  evaluates against SceneIndex. Keep those contracts distinct.
- `commitScene` remaps live atom and bond selection through
  `materializeFrameFromScene` maps before clearing the edit pool.

## Editing and topology

- Entering Edit promotes render indices only. Retain frame-backed metadata;
  edits overlay it lazily. `AtomSource.deleted` and `BondSource.deleted` are
  tombstones so deleted frame entities cannot reappear on the next save.
- Never eagerly clone all entity metadata merely to enter Edit mode.
- Topology belongs to the whole rebuild pass. Layer registration may add
  vertices/edges but never clear the graph. Use the pass's `changeKind` for
  topology-dependent caches.
- Keyboard routing in `BaseMode` uses document keydown gated by canvas
  `:hover` or focus. A pointerenter flag alone misses a pointer already over
  the canvas when the mode mounts.

Compute results that describe a displayed pipeline visualization must consume
that same result. Do not run a second independent clustering for the panel
while drawing the first clustering on the canvas.
