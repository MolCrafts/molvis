# VS Code configuration

Settings apply when a Quick look or Stage starts, and again when you change
`molvis.config` / `molvis.settings` (existing views receive `applySettings`).

## `molvis.config`

Stage construction options (`mountMolvis(container, config, settings)`):

```jsonc
{
  "molvis.config": {
    "showUI": true,
    "useRightHandedSystem": true,
    "ui": {
      "showInfoPanel": true,
      "showPerfPanel": false,
      "showContextMenu": true
    },
    "canvas": {
      "antialias": true,
      "alpha": false,
      "stencil": true
    }
  }
}
```

## `molvis.settings`

Use `molvis.settings` to override the camera, grid, graphics, scene effects
and lighting in open 3D views.

```jsonc
{
  "molvis.settings": {
    "showFps": true,
    "cameraRotateSpeed": 1.0,
    "cameraZoomSpeed": 1.5,
    "grid": {
      "enabled": true,
      "size": 100,
      "opacity": 0.3
    },
    "graphics": {
      "fxaa": true,
      "hardwareScaling": 1.0
    },
    "effects": {
      "ssao": true,
      "dof": false
    },
    "lighting": {
      "ambient": 0.6,
      "lightDir": [0.5, 0.5, -1]
    }
  }
}
```

Only `fxaa` and positive `hardwareScaling` belong under `graphics`. Put
`ssao`, `shadows` and `dof` under `effects`. If a field is unknown or invalid, select
**Details** on the notification to see its name in the MolVis output channel.
Other valid fields still apply.

Removing an override restores that field's Stage default, including individual
fields such as `grid.opacity`. Set `molvis.settings` to `{}` to clear all
overrides. Preferences you only changed in the viewer stay as you set them.

## `molvis.plugins`

Plugin sources every page panel — the Page, Quick look and the molecular
custom editors — loads, beside the plugins installed from the page's
Settings:

```json
"molvis.plugins": ["MolCrafts/molvis-plugins-official@v0.5.0"]
```

Each entry is `owner/repo` (the latest GitHub Release), `owner/repo@tag`, or
an `https://` URL for a locally served build — the same sources the web page
takes as `?plugins=` and Python as `Stage(plugins=[…])`. A plugin whose
manifest `molvis` range excludes this MolVis version is refused, with the
reason in its Settings row. The list is read when a panel opens or
on **MolVis: Reload View**. Entries are trimmed and deduplicated; blank or
non-string ones are named in **Output → MolVis**.

The page enables and remembers these sources. To stop loading one, remove it
from the setting and disable or uninstall it in **Settings → Plugins**.

## Apply changes

After editing config or settings, run **MolVis: Reload View** or reopen the
panel if a view does not pick up the change.

Prefer workspace settings for project conventions; user settings for hardware
preferences.

Continue with [Remote workspaces](remote.md).
