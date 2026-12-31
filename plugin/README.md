# `@molcrafts/molvis-plugin`

Authoring SDK for MolVis page plugins. Import this package — never monorepo
`page/` paths:

```ts
import {
  MolvisPlugin,
  type PluginAPI,
  pluginExternals,
} from "@molcrafts/molvis-plugin";
import { Button, Checkbox } from "@fluentui/react-components";
```

The umbrella re-exports the same values under `@molcrafts/molvis/plugin*`.
Prefer the scoped spelling: it is the package the host injects.

Scaffold a new plugin from
[molvis-plugin-template](https://github.com/MolCrafts/molvis-plugin-template)
(`npx molvis-plugin create`; the CLI is on npm as `molvis-plugin`).

## Exports

| Path                       | Contents                                          |
| -------------------------- | ------------------------------------------------- |
| `@molcrafts/molvis-plugin` | `MolvisPlugin`, contract types, `pluginExternals` |

Import controls and tokens from `@fluentui/react-components` 9.75.3. The host supplies this module through `pluginExternals` and renders contributions under its active provider.
