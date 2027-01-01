# @molcrafts/molvis-sketch

[![npm](https://img.shields.io/npm/v/@molcrafts/molvis-sketch?label=npm)](https://www.npmjs.com/package/@molcrafts/molvis-sketch)
[![License](https://img.shields.io/badge/license-BSD--3--Clause-blue)](LICENSE)

`@molcrafts/molvis-sketch` is the 2D structure editor of
[MolVis](../README.md). This directory contains the molecular graph it edits,
the reversible commands that change the graph, the canvas renderer and hit
testing, the image exporter, and an optional toolbar shell. The package is
written in TypeScript on the Canvas API and does not use React.

Within MolVis the sketch is the peer of the 3D engine
`@molcrafts/molvis-stage`; neither imports the other. Both depend on
[`@molcrafts/molvis-core`](../core), which supplies the `Frame` type of the
molpy WebAssembly kernels, the command history, the event emitter and the
theme. The umbrella package `@molcrafts/molvis` re-exports this package, and
[`@molcrafts/molvis-sketch-viewer`](../sketch-viewer) wraps it in the custom
element `molvis-sketch`. The [root README](../README.md) describes the project,
its other interfaces and its documentation.

## Installing @molcrafts/molvis-sketch

```bash
npm install @molcrafts/molvis-sketch
```

The package is an ES module and ships TypeScript declarations. A page that only
needs the `<molvis-sketch>` tag installs `@molcrafts/molvis-sketch-viewer`
instead.

## Building from source

The package is a workspace of the MolVis repository and is built with it; the
[root README](../README.md#building-from-source) gives the procedure. From the
repository root, this package alone is built and tested with:

```bash
npm run build:sketch
npm run typecheck:sketch
npm run test:sketch
```

## Example

`SketchBoard` is the editor without any interface of its own. It is bound to a
canvas, driven by method calls that are each one step of the undo history, and
read back as an image or as a molpy `Frame`. Coordinates are in ångström: a
default bond is `DEFAULT_BOND_LENGTH` (1.54 Å) long, so a drawing is a flat
structure (z = 0) the 3D engine can use as is.

```typescript
import { SketchBoard } from "@molcrafts/molvis-sketch";

const board = new SketchBoard();
board.mount(canvas);
board.resize(canvas.clientWidth, canvas.clientHeight);

const c = board.drawAtom({ element: "C", x: 0, y: 0 });
const o = board.drawAtom({ element: "O", x: 1.54, y: 0 });
board.drawBond({ i: c, j: o, order: 2 });
board.undo();

const svg = board.toSvg({ width: 1200, height: 800 });
const frame = board.toFrame();
```

`SketchComposer` adds the tool rails, the options bar and the properties panel
around a board, which remains reachable as `composer.board`:

```typescript
import { SketchComposer } from "@molcrafts/molvis-sketch";

const composer = new SketchComposer({ gui: true });
composer.mount(host);
composer.board.setTool("bond");
```

## Editing a board

`PlaceFragmentCommand` places a template in one undoable edit. Free placement
puts the root at `(x, y)`. With `targetAtom`, a `merge` template keeps the
existing atom and a `bond` template adds a single bond to the new root.
Inserted atoms keep their labels, implicit hydrogen counts, ports and charges.
Bonds keep their order and stereo. Set `color` to override template colors on
all new atoms and bonds. Invalid templates leave the drawing and undo/redo
history unchanged.

Use `board.insertSmiles("CCO")` to append a structure as one undoable edit.
Sketch lays it out beside the drawing and localizes aromatic bond orders.
Empty or invalid input throws without changing the drawing or its history.
Call `board.fitToView()` to frame the result. `board.toSmiles()` returns
dot-separated SMILES for all components, or `""` when there are no atoms.
Insertion throws for bond orders above three. Export throws for formal
charges outside the range −9 to +9.
The text carries connectivity, bond orders and formal charges. Save a Sketch
document to retain the layout, wedge marks, labels and figures.

Use `board.rotateSelection(degrees)` for a clockwise rotation (negative for
counterclockwise) and `board.flipSelection("horizontal")` or
`board.flipSelection("vertical")` to mirror left to right or top to bottom.
The centre is the centroid of the selected atoms and both ends of selected
bonds, counting each atom once. For example, to turn a three-atom group:

```ts
board.replaceSelectedAtoms([0, 1, 2]);
board.rotateSelection(30);
board.flipSelection("horizontal");
board.undo(); // Keep the rotation and undo the flip.
```

A non-finite angle throws before editing. Full turns, fewer than two atoms,
and disabled or read-only boards leave history unchanged.

- With the editor canvas focused, Ctrl+A (Cmd+A on macOS) selects all atoms,
  bonds and artwork. Holding Ctrl, Cmd, or Alt disables element and bond-order
  shortcuts.
- Ctrl/Cmd+C copies the selection to the
  board's own clipboard. Ctrl/Cmd+X copies and deletes it. Ctrl/Cmd+V pastes
  a selected copy down and to the right. Repeated pastes step farther along.
  Ctrl/Cmd+D duplicates the selection without changing the clipboard.
  Each cut, paste or duplicate takes one undo step.
- Attach 3–8 membered rings to empty canvas, atoms, or bonds. Click a bond
  with **Benzene** to share it with the new ring. Sketch keeps existing bond
  orders and adds as many alternating double bonds as fit. On shared carbons,
  new bonds replace implicit hydrogens as needed. If even single bonds would
  take a carbon above valence four, the drawing and undo history stay unchanged.
- Choose **More sketch commands → Clean up structure** or call
  `board.cleanUpStructure()` to redraw the whole structure around its current
  atom centroid. Chains and regular rings use the default bond length.
  Labels, colors and wedges are preserved, and artwork stays in place.
  Undo restores the original positions in one step.
  The command does nothing on a disabled or read-only board or without atoms.

`CompositeCommand` groups synchronous edits to the molecule and artwork into
one history entry. Undo runs the children in reverse order. If an edit or
redo fails, Sketch undoes the completed steps. If undo fails, Sketch reapplies
the steps it already reversed. In either case the history stays in place.
Each child must leave its own state unchanged if it throws. After successful
recovery the original error reaches the caller. If recovery also fails,
`AggregateError.errors` lists the original error first, followed by the
recovery errors. The drawing may then be only partly restored.

Host controls can call `board.copySelection()`, `board.cutSelection()`,
`board.paste()` and `board.duplicateSelection()`. Each returns whether it
handled the action. A copy includes selected atoms, both endpoints of
selected bonds, all bonds between copied atoms and selected artwork. Cutting
a bond alone leaves the original atoms in place, just like Delete.

## Capabilities

- Molecular model
  - `MoleculeGraph`: atoms with element, formal charge, display label and
    attachment-point marker; bonds of order 1 to 3 with wedge and hash stereo
  - Conversion to and from a molpy `Frame`
  - Layout of a topology that arrives without 2D coordinates
  - `SketchDocument`: atoms, bonds and annotations, saved as
    `.molvis-sketch.json`
- Drawing tools
  - Tools: atom, bond, chain, ring, fragment, charge, stereo, erase, select,
    pan, annotation
  - Rings of 3 to 8 members, aliphatic or benzene
  - Fragment templates: functional groups, rings and fused rings
  - Snapping of bond angles and of bond ends to atoms
  - Colour override per atom and per bond
- Figure annotations
  - Text labels, rectangles and ellipses
  - Repeat brackets: square, round, curly or hidden, with corner labels
  - Rotation, duplication and stacking order
- Editing
  - Every change is a reversible command; undo and redo
  - Selection by click and by marquee; moving and deleting a selection
  - Viewport: wheel zoom, pan, fit to view
  - Read-only and disabled states
- Rendering and export
  - Canvas rendering with light and dark themes
  - Depiction constants in one table, `DEPICTION_TOKENS`, read by the renderer
    and the exporter
  - `toSvg` and `toPng` on the board
  - Export dialog of the composer: SVG, PNG, JPEG, WebP, with cropping
- Hosts
  - `SketchBoard`: a canvas supplied by the host, with a state subscription
  - `SketchComposer`: built-in toolbars, or the canvas alone with `gui: false`
  - `SketchApp`: the board under the application interface shared with the 3D
    engine
- On a touch screen, pinch or spread two fingers to zoom around their midpoint.
  Move both fingers together to pan. Adding a second finger cancels the current
  drag or tap without adding an undo step. Lift both fingers before drawing again.
  Two-finger navigation also works in read-only previews.
- In **More sketch commands**, rotate the selection by 90° in either
  direction, choose **Rotate selection…** for another angle, or flip it
  horizontally or vertically. A flip swaps up and down wedges only where
  both endpoints move with the group. Figure objects stay in place.

## Documentation

- [Root README](../README.md): the MolVis project, the other packages and the
  links to the manual
- [`sketch-viewer`](../sketch-viewer/README.md): the `molvis-sketch` custom
  element and the standalone editor
- [Sketch: 2-D structures and figures](https://docs.molcrafts.org/molvis/tutorial/sketch/)
  in the manual: the tools, options and keyboard shortcuts of the editor, the
  figure objects and the export dialog
- [Web installation](https://docs.molcrafts.org/molvis/interfaces/web/install/)
  in the manual: which package to install for which use
- [Testing](https://docs.molcrafts.org/molvis/development/testing/) in the
  manual: the test commands and rules that apply to this package

## Directory organization

- [`src/board`](src/board): `SketchBoard`, the renderer, hit testing, the
  viewport and the key map
- [`src/commands`](src/commands): The reversible editing commands
- [`src/geometry`](src/geometry): Ring and fragment templates, chain
  construction and snapping
- [`src/export`](src/export): The SVG and raster image exporter
- [`src/style`](src/style): Depiction constants, atom labels and element
  colours
- [`src/ui`](src/ui): `SketchComposer` and its dialogs
- [`tests`](tests): Unit tests, mirroring `src`

## License

This package is distributed under the [BSD 3-Clause License](LICENSE).
