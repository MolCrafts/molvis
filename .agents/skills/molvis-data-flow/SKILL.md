---
name: molvis-data-flow
description: Maintain MolVis source ingestion, trajectory streaming, mrec readers, byte-range transports, periodic coordinates, and WASM object ownership. Use when changing loaders, DataSources, frame composition, workers, or MolRS handles.
---

# MolVis data flow

## Scene ingress and identity

- Use `DataSource` subclasses to convert sources into `Trajectory`/`Frame`, then
  compose → transform → draw. GUI and RPC loading use this same pipeline.
  HTTP and SSH are host transports, not DataSource kinds or MolRS concepts.
- Open/reset starts with an empty pipeline and a length-one
  `System.trajectory`; zero-source composition produces an empty Frame.
  Adding files to a loaded scene composes sources rather than silently replacing
  existing data. STL is a mesh overlay via `loadMeshOverlay`, not an atom source.
- Preserve MolRS atom `id` values at the boundary, including masks and bond
  endpoints. IDs are not row indices. Build render-row maps at apply time and
  reject unknown IDs. WASM ID columns use `BigUint64Array`; GPU indices and CSR
  maps use `Uint32Array`.
- Atom identity (`stage/src/pipeline/atom_identity.ts`) is the `id` column,
  else the row. Row-dropping steps (Hide, Delete) write the kept atoms' `id`
  when the frame had none, and a canvas commit writes `id` for every atom
  (source ids kept, added atoms past the largest), so identities survive
  filters, edits and frames. Atom-list named selections, `nameSelection`
  and the selection kept across structural updates store identities, never
  drawn rows.
- A pipeline run yields a frame plus `context.outputs`
  (`stage/src/pipeline/outputs.ts`). Per-atom properties are `atoms`
  columns and grids/volumes the `grid` block; selections, global attributes
  (`<step id>.<name>`, one value per frame), tables, surfaces and polyhedra
  go in `outputs`, keyed by the publishing step. Add no other side channel
  to `PipelineContext`.
- `pipeline.compute` presents: the newest call aborts the run in flight
  (`context.signal`), which rejects with `PipelineCancelledError` before it
  paints; `app.applyPipeline` then returns `null`. `pipeline.evaluate(k,
  object)` computes frame k without draws (a box provider still writes its
  cell) and with its own step cache. Heavy steps run on the shared compute
  worker (`compute/protocol.ts`; Molecular surface is the `surface` job,
  built by `algo/surface/molecular_surface_build.ts`) and pass the signal
  on. Full atom and bond draws of 100 000 rows or more are the
  `atom-instances` / `bond-instances` jobs: the main thread resolves styles
  per species and copies coordinates out of WASM memory, and the worker runs
  the same plain-array kernels as small draws (`artist/atom_instances.ts`,
  `artist/bond_instances.ts`) and transfers the buffers back. Kernels the
  worker imports stay free of `compute/runtime` and of the `@babylonjs/core`
  root (use `@babylonjs/core/Maths/math.vector`). The stage-viewer CDN bundle
  ships both workers as separate lib items at the dist paths the spawn
  module names, because rslib does not fold `new Worker(new URL(...))`.
- A step that needs another frame reads `await context.upstreamAt(k)`: the
  steps before it evaluated at k, never the raw trajectory. Analysis walks
  `new PipelineTrajectory(object)`, and `evaluateSeries(object, key, frames)`
  reads one published attribute per frame; both evaluate without presenting.
  A selection producer publishes `<id>.count`.
- Use `DType` from `stage/src/utils/dtype.ts` for column dispatch. Preserve
  concrete storage widths, domain IDs, and metadata rather than guessing types.
- Keep derived transforms immutable. For WASM ownership, read
  [MolRS handles](references/molrs-handles.md) before changing object lifetime.

## Readers and transports

MolRS owns format scanning, frame indexes, and one-frame decode. Hosts supply
bytes; `.molidx` only caches the byte offsets and lengths emitted by MolRS.
Do not build host-side format scanners. Read [streaming contracts](references/streaming.md) for mrec,
worker transfers, sidecars, and VS Code restrictions.

The source map starts at `stage/src/io/index.ts`, `stage/src/io/reader.ts`,
`stage/src/io/zarr.ts`, `stage/src/pipeline/data_source.ts` (source
composition over molrs `Block.overlay` / `Block.withTrajectory` /
`Frame.concat`), and
`stage/src/transport/trajectory_worker/`. Reuse these paths instead of adding a
parallel ingress or decoder.

## Project files

Saving and reopening a scene goes through `stage/src/project/`: rows by
stable modifier type with their parameters, the document checked whole
before anything is replaced; another format is refused, never upgraded. Read
[project files](references/project-files.md) before changing what a scene
saves or how a modifier's parameters change.

## Coordinate policy

- After composition, `applyWrapIfEnabled` in `stage/src/coords/wrap.ts` is the
  single atom-coordinate wrapping gate controlled by `wrapEnabled`.
- Only atom columns are wrapped with `Box.wrap`. Bond and ribbon continuity
  uses draw-time minimum-image `Box.delta`; do not rewrite atom columns again.
- Molecular surface fields default to atom AABB plus padding, nonperiodic, so
  surfaces follow the displayed molecule. Explicit bulk `domain: "cell"` uses
  the periodic orthorhombic frame box. Native CUBE/CHGCAR grids retain their
  file box and periodic meshing policy; atom wrapping does not rewrite grids.
- Auto-attach default visuals via `matches`; opt-in analysis uses applicability
  menus. Do not make analysis silently replace element colors or representations.

Preserve the rendering pass's `changeKind` when data changes; see
[molvis-rendering](../molvis-rendering/SKILL.md).
