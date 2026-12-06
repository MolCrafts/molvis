# Project files

A project (`molvis.project/v3`, `stage/src/project/`) is a document, not a
GPU dump: data sources are the only molecular truth, the pipeline is a recipe
replayed on top, and view state restores the camera and appearance.

## Modifier rows

- A row records `type` — the modifier's stable type id (`Modifier.typeId`,
  the class's own `static TYPE`, the `ModifierRegistry` key) — never its
  display name. Hydrate builds it with `ModifierRegistry.byType`; renaming a
  modifier must not change its `TYPE`.
- `version` is the parameter schema's version, `schemaVersion(schema)` =
  1 + `schema.migrations.length`. Hydrate runs `migrateParams` from the
  saved version, then `restoreParams` (lenient: a field that no longer fits
  keeps its default, with a warning). A record from a newer schema is
  restored leniently with a warning; it is never downgraded.
- To change a parameter's name, unit or shape, append a migration to the
  schema. Never edit or remove one: old files replay every step after their
  version.
- Every modifier a scene can hold has a registry entry, menu or not
  (`userAddable: false`): a canvas selection, the loader's bond remap.
  A type that is not registered (a plugin not loaded, a remote step) is
  skipped with a warning naming it.
- Plugin modifiers report the namespaced kind (`plugin.<id>.<kind>`) as
  their type; the host stamps it on each instance.

## Older formats

`upgradeProject` (`stage/src/project/migrate.ts`) upgrades v1/v2 documents
and validates the whole document before hydrate replaces anything. v2 rows
named modifiers by display name; a frozen table of v2 names maps them to
types, so a later rename does not break them. Add a new format version with
an upgrade step from the previous one; never change what an old version
means.
