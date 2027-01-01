# Page plugins

MolVis loads third-party ESM plugins at runtime (Settings UI, VS Code
`molvis.plugins`, or Python `Stage(plugins=[…])`).

## Domain-oriented contributions

Plugins extend **domains**. UI for a domain is registered **with that domain**
— there is no free-floating `api.ui` bag.

| Domain      | Logic                        | UI (owned by the domain)                                        |
| ----------- | ---------------------------- | --------------------------------------------------------------- |
| `modifiers` | pipeline factory             | property panel (`register(..., { panel })`)                     |
| `modes`     | interaction mode             | tools panel (`register(..., { panel })` / `registerToolsPanel`) |
| `analysis`  | compute                      | left Analysis picker + params + result (`register(spec)`)       |
| `commands`  | named action                 | optional toolbar (`register(..., { toolbar })`)                 |
| `panels`    | workbench                    | bottom panel tab (`register({ position: "bottom", … })`)        |
| `overlays`  | scene decoration             | —                                                               |
| `settings`  | plugin prefs                 | Settings section for _this_ plugin                              |
| `project`   | state saved in project files | —                                                               |
| `rpc`       | JSON-RPC                     | —                                                               |

When a plugin contributes a bottom panel, **Open bottom panel** appears in the
viewer toolbar. Drag the separator or focus it and use the up and down arrows.
MolVis remembers the open size across reloads. Switching tabs keeps each
plugin's local state.

Official scaffold (folders per domain) is the
[molvis-plugin-template](https://github.com/MolCrafts/molvis-plugin-template)
CLI. It is published to npm as `molvis-plugin` and run with
`npx molvis-plugin create`.

Official **collection** (meta + per-plugin packages, e.g. LAMMPS eq input):
[MolCrafts/molvis-plugins-official](https://github.com/MolCrafts/molvis-plugins-official).

### API sketch

```ts
api.modifiers.register("Scale X", "Modification", () => new ScaleXModifier(), {
  panel: ScaleXPanel,
});

api.analysis.register({
  id: "my-rdf",
  label: "My RDF",
  params: [{ name: "bins", label: "Bins", kind: "int", default: 50 }],
  run: async ({ app, params }) => ({
    data: {
      /* … */
    },
  }),
  resultKind: "scalar",
  // optional: renderResult: ({ result }) => <… />,
});

api.commands.register("export-csv", fn, {
  toolbar: { label: "Export CSV" },
});

api.modes.register("highlight", (app) => new HighlightMode(app), {
  panel: { id: "hl-tools", title: "Highlight", render: HighlightTools },
});
// Or extend a built-in mode's tools column:
api.modes.registerToolsPanel("view", {
  id: "extra",
  title: "Extra",
  render: ExtraViewTools,
});

api.settings.registerSection({
  id: "prefs",
  title: "My plugin",
  render: PrefsForm,
});

api.overlays.add(overlay);
api.rpc.registerMethod("ping", () => "pong");

// Saved in `.molvis.json` projects under `plugins["plugin.<id>.notes"]`.
// `restore` runs after the scene is rebuilt; it gets `undefined` when the
// project holds nothing for this id.
api.project.register({
  id: "notes",
  save: () => store.toJSON(),
  restore: (state) => store.replace(state ?? []),
});
```

### Command palette

Pass `toolbar` to `api.commands.register` to list the command under
`toolbar.label` in the command palette (Ctrl/Cmd+Shift+P). Return the promise
for any asynchronous work. The palette opens `toolbar.opensDialog` only after
the command succeeds.

If the command throws or its promise rejects, the viewer shows the command
label and error message and logs the error with the plugin ID. Successful
commands produce no automatic status message. When you call `app.execute`
directly, handle the thrown error or rejected promise in your own code.

## Install

Users only ever type a **GitHub repo** — never a release download URL.

1. **Settings → Plugins** — `owner/repo` (→ **latest Release**) or
   `owner/repo@v1.2.3`. Local debug only: `http://127.0.0.1:4173/`.
2. **VS Code** — `"molvis.plugins": ["owner/repo@v1.2.3"]` then reload view.
3. **Python** — `Stage(plugins=["owner/repo@v1.2.3"])` or URL `?plugins=…`.

**What the host does:** short key → GitHub Release base
(`…/releases/download/{tag}/`) → fetch `molvis.plugin.json` → resolve relative
`entry` (`plugin.js`, or `dist/plugin.js` rewritten to flat `plugin.js` on
Release layout). Settings / storage keep `owner/repo[@tag]` only.

**Distribution:** plugins ship **built assets on GitHub Releases** (flat files:
`molvis.plugin.json` + `plugin.js` + any workers). `dist/` is **not** committed.
CI builds on every PR; tagging `v*` runs the release workflow and uploads assets.

Trust model: remote code runs in the page; no allowlist. Only install trusted sources.

`localStorage` (`molvis.plugins.v1`) remembers Settings installs and sources
enabled by the host. To stop loading a source, remove it from the host list
and disable or uninstall it in **Settings → Plugins**.

If `activate(api)` throws or rejects, **Settings → Plugins** shows the error.
Use **Reload** to retry. Disabling, removing, or reloading a plugin cancels
its pending activation. MolVis removes its contributions and ignores later
registrations through that API.

Implement `deactivate(api)` to unsubscribe listeners and release resources
you acquired directly. MolVis calls it even if activation failed or is still
pending, so handle partial setup and cancel outstanding work.

## Package layout

What the scaffolder writes:

```
my-plugin/
  molvis.plugin.json           # entry: dist/plugin.js (local) / plugin.js (Release)
  .github/workflows/release.yml  # tag v* → build + flat assets on a Release
  dist/                        # gitignored — npm run build
  src/
    index.tsx                  # activate → domain registers (MolvisPlugin subclass)
    modifiers/…
    analysis/…
    commands/…
    settings/…
    modes/README.md            # prose: a real mode needs a pointer lifecycle
    overlays/README.md         # prose: overlays own Babylon meshes
```

There is no `scripts/` directory: packaging lives in the release workflow.

### Manifest

Repo-root `molvis.plugin.json` points at **relative** assets only — never absolute
CDN/release URLs. Users install the **repo**, not this file’s path.

```json
{
  "id": "com.example.my-plugin",
  "name": "My Plugin",
  "version": "0.2.0",
  "molvis": "^0.4.0",
  "entry": "dist/plugin.js"
}
```

- **`molvis`** is required: the semver range of host versions the plugin
  supports, starting on the interface line it was built for. Before 1.0 each
  minor release is its own plugin interface (0.4 moved host modules onto a
  global and removed the SDK's controls), so state `^0.4.0`, not `>=0.2.0`.
  The host refuses a plugin whose range does not include its own version,
  whose lowest admitted version is on another interface line, or that states
  none, naming both versions in the error.
- **Local serve:** `entry` stays `dist/plugin.js` next to the repo-root manifest
  (or serve `dist/` and use a local manifest there).
- **Release packaging** (inline in the repo's `release.yml`): copies `dist/`
  top-level files flat, rewrites `entry` → `"plugin.js"`, and uploads them.
  The host also strips a leading `dist/` when `layout === "release"`, so a
  non-rewritten manifest still loads. The template's `release.yml` already
  does this rewrite.

### One module

The host fetches `entry` and imports that file unchanged. A plugin is
therefore **one ES module**: build it with
`performance.chunkSplit.strategy: "all-in-one"` (no relative chunk imports)
and with `pluginExternals` (no bare host imports — see Build rules). The
import error names both rules when a bundle breaks one. Non-module assets
(workers, wheels) sit next to `plugin.js` on the same Release; the module
body finds them through `globalThis.__MOLVIS_PLUGIN_ENTRY__`, the entry's
network URL while the body runs.

## Build rules

Every module the host shares must be **external** in your bundle. Do not
retype the list — import it. Each entry is a `var` external reading
`globalThis.__MOLVIS_PLUGIN_HOST_MODULES__["<specifier>"]` (`PLUGIN_HOST_GLOBAL`),
where the host publishes its copy before importing the plugin; the `var`
prefix overrides any `externalsType` in your config.

```ts
// rsbuild.config.ts — import the externals subpath so Node does not
// evaluate the SDK barrel (which pulls stage → molrs WASM).
import { pluginExternals } from "@molcrafts/molvis-plugin/externals";

export default defineConfig({
  output: { externals: pluginExternals },
});
```

`pluginExternals` covers `react`, `react-dom`, `react-dom/client`,
`react/jsx-runtime`, `react/jsx-dev-runtime`, `@molcrafts/molvis-stage`,
`@molcrafts/molvis-stage/export-gltf`, `@molcrafts/molvis-plugin`,
`@fluentui/react-components`, `@molcrafts/molvis-core/{molrs,keys,elements}`,
and `@molcrafts/molplot`.

Both directions of a mismatch break something, which is why the list is code
rather than prose:

- **externalized but not published** → the bundle reads `undefined`.
- **published but not externalized** → a second copy of React/molrs/WASM, with
  class identities that are not `===` the host's.

The host's publish map (`page/src/plugins/host_shared.ts`) is checked against
this list with `satisfies` at compile time, so the two cannot drift apart
silently.

Declare `@fluentui/react-components` 9.75.3 as a peer. The loader resolves that bare import to the page’s module. Contributions render inside the active host provider and receive its theme, renderer and portal container.

## Public SDK (never import `page/`)

Scaffold from
[molvis-plugin-template](https://github.com/MolCrafts/molvis-plugin-template)
(Clack UI). The package is on npm as `molvis-plugin`:

```bash
npx molvis-plugin create my-plugin
npx molvis-plugin create my-plugin --id com.acme.demo --name "Acme Demo" -y
```

Import from the SDK package:

```ts
import {
  MolvisPlugin,
  type PluginAPI,
  pluginExternals,
} from "@molcrafts/molvis-plugin";
import { Button } from "@fluentui/react-components";
```

| Path                               | Contents                                                           |
| ---------------------------------- | ------------------------------------------------------------------ |
| `@molcrafts/molvis-plugin`         | `MolvisPlugin` base, contract types, `pluginExternals`             |
| `@molcrafts/molvis-plugin/testing` | `recordingPluginAPI`, `fakePluginAPI`, `mapStorage` for unit tests |

The umbrella re-exports the same values under `@molcrafts/molvis/plugin*`, but
prefer the scoped spelling above: it is the package that is actually
published and injected, and one name per thing is worth more than a synonym.

Implementation may live under monorepo `plugin/` + `page/` (host loader), but
plugin **authors** must not name `page` in import paths. Use Fluent controls and tokens directly in contributed panels.

### Test a plugin in Node

Use `recordingPluginAPI` to check what your plugin registers during activation.
Pass your plugin's id so the recorded names match the page.

```ts
import assert from "node:assert/strict";
import { recordingPluginAPI } from "@molcrafts/molvis-plugin/testing";

const host = recordingPluginAPI({ pluginId: "org.lab.viewer" });
host.api.commands.register("io.label", (_app, filename: string) =>
  filename.toUpperCase(),
);
assert.equal(host.contributions[0].id, "plugin.org.lab.viewer.io.label");
assert.equal(host.runCommand("io.label", "water.xyz"), "WATER.XYZ");
host.disposeAll();
assert.equal(host.contributions.length, 0);
```

For an existing plugin, call `await plugin.activate(host.api)` in place of the
registration above. Each call adds one entry with `domain`, `method`, namespaced
`id` and `args` in call order. For analyses, `args` holds a shallow copy of the
spec with its namespaced id, so reusing a spec preserves each registered handler.
The recorder uses `namespacePluginId`
from `@molcrafts/molvis-stage/plugin-id` for every entry. For overlays the
instance keeps its own id, which the page uses for removal.
Only bottom panels are accepted. The recorder
doesn't render UI or construct a Stage. Supply `app`, `log` or `storage` alongside
`pluginId` if your plugin needs them.

Use `runCommand(name, args)`, `runAnalysis(name, params)` or
`callRpc(name, params, buffers)` with local names, including dotted names.
Each returns the handler's result or promise. Unknown names throw and list
the available names in that domain. `disposeAll()` clears the list and handlers.
For no-op domains with optional overrides, use `fakePluginAPI`.

## Relation to compile-time extension

Fork-time extension still works as in [extending.md](./extending.md). Runtime
plugins wrap the same registries behind a dynamic loader.
