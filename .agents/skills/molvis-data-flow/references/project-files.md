# Project files

A project (`molvis.project/v3`, `stage/src/project/`) is a document, not a
GPU dump: data sources are the only molecular truth, the pipeline is a recipe
replayed on top, and view state restores the camera and appearance.

## What a project holds

- `view`: camera and projection, representation, coloring, materials,
  lighting, effects, background. `settings`: scene settings (the grid);
  device settings (FXAA, hardware scaling, camera speeds) stay local.
- `objects`: every `MolecularObject`, the primary first — its pipeline
  rows, named selections, representation layers, playhead `frame`, `wrap`,
  visibility and root transform.
- `overlays`: the overlays the user added — a registered overlay type or an
  atom mark — as `{type, props, visible}`, rebuilt after the draw through
  `AddOverlayCommand` / `MarkAtomCommand`. Overlays a modifier draws are
  added with `overlayManager.add(o, { derived: true })` and are not saved:
  the pipeline rebuilds them. A type no longer registered loads with a
  warning and is skipped.
- `measurements`: the atoms of each distance, angle and dihedral on the
  primary and the display format; values are measured again on load.
- `plugins`: JSON state by namespaced provider id, from
  `registerProjectState` (`api.project.register` in a plugin). On load every
  provider's `restore` runs last — with `undefined` when the project holds
  nothing for it — and state whose plugin is not loaded is skipped with a
  warning (and dropped on the next save).
- Sources saved by reference: a source whose `DataSource.reference` is set
  (`{kind: "url" | "path", location, format, section?}`, passed as the last
  argument of `loadFileContent` / `loadMrecSource` or `reference` in
  `loadFileStream` options) is saved without its frames;
  `serializeProject(app, {embed: true})` saves them as well. The reference
  lapses once the source's trajectory is edited (`Trajectory.edited`), and an
  extend load (a concatenation) has none, so both are embedded. The page sets
  `url` for structures opened from a link; a file picked or dropped in a
  browser cannot be read again and is always embedded.
- Saving reads only committed state: data comes from data sources, never
  from GPU buffers or an uncommitted edit overlay.

## Loading

`hydrateProject` checks the whole document (`checkProject`,
`stage/src/project/check.ts`), then builds every
object (`prepareObject` in `stage/src/project/object_state.ts`: sources from
frames, modifiers from types, dry runs of selections and layers) before it
replaces anything; a bad file leaves the scene as it was. Each object's
pipeline is put back with `Pipeline.restoreEntry`: in its saved order and
under its saved ids (scripts address entries by id), with no placement by
capability and no companion draws — the saved list already holds both. Sources saved by
reference only are read first (`project/source_reference.ts`): a `url` is
fetched, a `path` goes to `hydrateProject(app, doc, {readSource})`; one
error names every source that could not be read. Sources are added
raw — the saved pipeline already holds the draws auto-attach once made — and
the playhead is the first source unless a longer trajectory file follows.
Other objects are dropped and rebuilt with `app.objects.create`. A file
named `*.molvis.json` (`isProjectPath`) opened through the page's
`loadFileSmart` replaces the scene.

## Modifier rows

- A row records `type` — the modifier's stable type id (`Modifier.typeId`,
  the class's own `static TYPE`, the `ModifierRegistry` key) — never its
  display name. Hydrate builds it with `ModifierRegistry.byType`; renaming a
  modifier must not change its `TYPE`.
- Hydrate restores a row's `params` with `restoreParams` (lenient: a field
  that no longer fits keeps its default, with a warning). Parameters carry
  no version and are never migrated: renaming or re-scaling one changes what
  files mean, and older files load with the defaults for what no longer fits.
- Every modifier a scene can hold has a registry entry, menu or not
  (`userAddable: false`): a canvas selection, the loader's bond remap.
  A type that is not registered (a plugin not loaded, a remote step) is
  skipped with a warning naming it.
- Plugin modifiers report the namespaced kind (`plugin.<id>.<kind>`) as
  their type; the host stamps it on each instance.

## Other formats

`checkProject` reads `molvis.project/v3` version 3 and nothing else: a file
another format wrote is refused with an error naming both formats. A format
change is a new version that refuses the old one; there is no upgrade path.
