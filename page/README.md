# MolVis Page

React 19 product shell for MolVis — the shared human-review surface for browser,
Python/Jupyter, VS Code (Open Page), and agent-driven RPC sessions.

Includes:

- Tabs that each show a structure in 3D (`MolvisWrapper`) or as a 2D sketch
- Mode panels, OVITO-shaped pipeline UI, left Analysis
- Trajectory timeline, export, settings, command palette
- Bidirectional RPC and selection feedback for agent workflows

## Tabs

**New tab** opens an empty structure; open or drop a file there. **Tab
contents**, beside it, chooses which of the page's structures the tab shows
and whether in 3D or as a 2D sketch. Drag a tab to a pane's edge, or press
Ctrl+Shift+Arrow, to see tabs side by side. The toolbar, panels and timeline
act on the structure of the tab in front.

- A structure has one 3D canvas and one drawing, so each is in one tab at
  most; choosing a view that is already open brings its tab forward. To see a
  structure twice in 3D — two frames of a trajectory, two styles — use **Open
  a copy in a new tab**. The copy is independent: it holds its own frames and
  leaves out unsaved edits.
- A page holds at most 12 structures, because browsers limit WebGL contexts.
- The first structure is the page's own. Python, a WebSocket controller, the
  VS Code host and deep links act on it, whichever tab is in front, and it
  stays on the page when its tab closes. Other structures leave with their
  last tab.

## Development

```bash
npm install
npm run dev
```

## Tests

```bash
npm run test:page          # from the repository root
# or
npm test -w page
```

Tests live under `tests/` and mirror `src/` where practical. They run in plain
Node (Rstest, no browser mode), so only browser-independent helpers are
covered; React components and hooks have no tests. Generated browser artifacts and Python cache
files do not belong in test directories.

## Build

```bash
npm run build
```

## Structure

- `src/App.tsx` application shell and panel layout
- `src/MolvisWrapper.tsx` mounts and manages the MolVis runtime
- `src/ui/` mode panels, pipeline controls, dialogs, and analysis views
- `tests/` component, hook, plugin-contract, and layout regression tests

This package is the primary web UI surface for MolVis, not a minimal canvas demo.
