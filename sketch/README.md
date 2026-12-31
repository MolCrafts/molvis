# @molcrafts/molvis-sketch

Canvas-based 2D molecule sketch editor for MolVis. It provides an editable
molecular graph, undoable commands, hit testing, viewport controls, optional
icon toolbars (`SketchComposer` with a stage-like `gui` flag), and a state API
for custom host chrome.

## Install

```sh
npm install @molcrafts/molvis-sketch
```

## Basic usage

### With built-in chrome (`gui: true`, default)

```ts
import { SketchComposer } from "@molcrafts/molvis-sketch";

const host = document.querySelector<HTMLElement>("#host");
if (!host) throw new Error("missing host");

// Icon rails + fragment templates + canvas. Same idea as stage `gui`.
const composer = new SketchComposer({ gui: true });
composer.mount(host);

composer.board.setTool("bond");
// Host-only actions: append into composer.extraSlot (common rail, no overlay)
composer.unmount();
```

### Host theming

The composer uses Fluent Web Components and the MolVis light and dark themes.
The page announces mode changes through `molvis:theme-change`. An explicit
board theme takes precedence for canvas rendering.

**Not** UI tokens: ChemDraw/ACS heteroatom label colors (`SKETCH_ELEMENT_COLORS`)
are scientific structure-formula conventions.

Bond angles, label size, stroke weight, and double-bond spacing are
depiction tokens in `style/depiction-tokens.ts` (`DEPICTION_TOKENS`). The
layout and both painters read that file. Do not hardcode those ratios in
the renderer or the exporter.


### Headless / host-owned chrome (`gui: false`)

```ts
import { SketchBoard } from "@molcrafts/molvis-sketch";

const canvas = document.querySelector<HTMLCanvasElement>("#sketch");
if (!canvas) throw new Error("missing sketch canvas");

const board = new SketchBoard();
board.mount(canvas);
board.resize(canvas.clientWidth, canvas.clientHeight);

board.setTool("bond");
board.setBondOrder(1);

const unsubscribe = board.subscribe((state) => {
  undoButton.disabled = !state.canUndo;
  redoButton.disabled = !state.canRedo;
});

// Call these when the host is torn down.
unsubscribe();
board.unmount();
```


The board accepts and returns immutable `MoleculeData` snapshots:

```ts
const data = board.getMoleculeData();
board.loadMoleculeData(data);
const frame = board.toFrame();
```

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

Sketch tracks implicit hydrogens on atoms with an `Atom2D.hydrogens` count,
including labels such as OH and NH₂ imported from a Frame. Drawing or
strengthening a bond subtracts the increase in bond order from each tracked
end, down to zero. Weakening or erasing a bond gives those hydrogens back.
Changing an element clears its count. Sketch leaves atoms without a count
untracked and writes the updated counts to `atoms.h_count` on export.
Frames use zero for both untracked and depleted counts, so only positive
counts start tracking on Frame import. Sketch documents preserve the distinction.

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

`CompositeCommand` groups synchronous edits to the molecule and artwork into
one history entry. Undo runs the children in reverse order. If an edit or
redo fails, Sketch undoes the completed steps. If undo fails, Sketch reapplies
the steps it already reversed. In either case the history stays in place.
Each child must leave its own state unchanged if it throws. After successful
recovery the original error reaches the caller. If recovery also fails,
`AggregateError.errors` lists the original error first, followed by the
recovery errors. The drawing may then be only partly restored.

SVG and PNG exports are fitted to the molecule and omit editor-only selection,
hover, marquee, and gesture feedback:

```ts
const svg = board.toSvg({ width: 1200, height: 800 });
const png = await board.toPng({
  width: 1200,
  height: 800,
  pixelRatio: 2,
});
```

## Editor controls

- Drag with the bond or chain tool to place connected atoms; both tools can
  start on empty canvas. Chain creates at least two fixed-length single bonds
  in a carbon zig-zag with 120° internal angles; drag farther to add more
  segments, while shorter drags are ignored.
- Drag selected atoms or bonds with the select tool. Drag empty canvas for a
  marquee selection.
- Choose **More sketch commands → Clean up structure** or call
  `board.cleanUpStructure()` to redraw the whole structure around its current
  atom centroid. Chains and regular rings use the default bond length.
  Labels, colors and wedges are preserved, and artwork stays in place.
  Undo restores the original positions in one step.
  The command does nothing on a disabled or read-only board or without atoms.
- With the editor canvas focused, Ctrl/Cmd+C copies the selection to the
  board's own clipboard. Ctrl/Cmd+X copies and deletes it. Ctrl/Cmd+V pastes
  a selected copy down and to the right. Repeated pastes step farther along.
  Ctrl/Cmd+D duplicates the selection without changing the clipboard.
  Each cut, paste or duplicate takes one undo step.
- In **More sketch commands**, rotate the selection by 90° in either
  direction, choose **Rotate selection…** for another angle, or flip it
  horizontally or vertically. A flip swaps up and down wedges only where
  both endpoints move with the group. Figure objects stay in place.
- Attach 3–8 membered rings to empty canvas, atoms, or bonds. Click a bond
  with **Benzene** to share it with the new ring. Sketch keeps existing bond
  orders and adds as many alternating double bonds as fit. On shared carbons,
  new bonds replace implicit hydrogens as needed. If even single bonds would
  take a carbon above valence four, the drawing and undo history stay unchanged.
- Color is an independent override, not a drawing tool. Enable it while using
  Atom, Bond, Chain, Ring, Charge, or Stereo to color affected content; disable
  it to use element and theme defaults. A current selection can be recolored or
  reset as one undoable edit.
- Use the mouse wheel to zoom and hold Space while dragging to pan.
- On a touch screen, pinch or spread two fingers to zoom around their midpoint.
  Move both fingers together to pan. Adding a second finger cancels the current
  drag or tap without adding an undo step. Lift both fingers before drawing again.
  Two-finger navigation also works in read-only previews.
- Use Undo/Redo for every molecular edit. Loading a molecule starts a fresh
  history root.

The package is ESM-only and ships TypeScript declarations.

Host controls can call `board.copySelection()`, `board.cutSelection()`,
`board.paste()` and `board.duplicateSelection()`. Each returns whether it
handled the action. A copy includes selected atoms, both endpoints of
selected bonds, all bonds between copied atoms and selected artwork. Cutting
a bond alone leaves the original atoms in place, just like Delete.

Documentation and static pages that only need the `<molvis-sketch>` tag
should install `@molcrafts/molvis-sketch-viewer` and load `dist/main.js`.
Bundlers that already import this engine can call `defineMolvisSketch` from
`@molcrafts/molvis-sketch-viewer/element`.

## Scientific figures

The left rail groups navigation, molecular tools and figures. The options
bar above the drawing follows the active tool or selected object. Zoom and
Fit are in the lower-right corner of the drawing.

Hold a tool with variants, use its menu button, or press Alt+Down to choose a
variant. Ring includes the fragment library. Repeat brackets can be square,
round, curly or hidden. Enter up to four corner labels in the properties
panel. With **No brackets**, only filled labels appear in exports.

Drag to place a shape. Sketch selects it on release. Drag its corners to
resize or its round handle to rotate. Hold Shift to preserve the proportions
while resizing or snap rotation to 15° increments. Use **Lock figure tool**
(Q) for repeated placement. The options above the drawing include stroke,
a 90° rotation, duplicate, position lock and delete. The properties panel
applies edits to labels, geometry and stroke as you go.

Press T and click the canvas to type a new label. You can also double-click
empty canvas with **Select** to start a label. Double-click an existing
label or a circle, or select it and press Enter, to edit its text in place.
Enter inserts a line break. Escape, Ctrl/Cmd+Enter, or a click outside
finishes the edit. Shape labels move with their shapes. Drag a panel by
its edge to leave the interior available for marquee selection.

In **Select** or **Bond**, left-click a bond to select it. Click the selected
bond again to cycle single → double → triple → single. Shift+click adds or
removes a bond from the selection. Drag to move the selection. The bond order
in the tool options applies to bonds you draw.
Drag the end of a new bond toward an atom label to connect to that atom.
You can also drag an existing bond or its free carbon tip onto an atom label.
Near figure text, the free endpoint snaps to the text edge. Text is drawn
directly on the canvas and in exported images.

With **Select**, double-click an atom label to edit its display text in
place. Press Enter or click outside to save, or press Escape to cancel.
Clear the text to restore the element symbol. Custom labels are saved with
the drawing and appear in image exports. Use **Atom** to change the element.

In Select, Pan, or a figure tool, V selects, H pans, R draws rectangles, O
draws ellipses, and E erases. Chemical tools keep their element shortcuts.
With the canvas focused, Ctrl+A (Cmd+A on macOS) selects all atoms, bonds,
and artwork. Holding Ctrl, Cmd, or Alt disables element and bond-order shortcuts.
Shift+1 fits the whole drawing. The Atom tool offers `*` for attachment points.

Use **Save Sketch document** and **Open Sketch document** in the command bar to save or reopen a `.molvis-sketch.json` drawing.
**Export image** previews the complete drawing and starts with **Auto crop**
enabled. Clear the crop to keep the whole image, or drag on the preview to
set the crop yourself. Choose SVG, PNG, JPEG, or WebP before saving.
The image dialog previews and exports on white paper with dark ink in both
editor themes. Choosing a transparent background removes the paper. Colors
assigned to individual atoms, bonds, and figures are preserved.
**Fit** and image export include all figure objects.
Opening a file in the editor is undoable. The same file can be loaded in
Python with `Sketch.load_document` and read back with `Sketch.document`.

```ts
const { board } = composer;
board.drawAnnotation({
  kind: "bracket",
  x: 0,
  y: 0,
  width: 3,
  height: 1.4,
  variant: "square",
  cornerLabels: {
    topLeft: { text: "*", size: 0.6 },
    bottomRight: { text: "n", size: 0.6, italic: true },
  },
});
const drawing = board.getSketchDocument();
board.loadSketchDocument(drawing);
board.fitToView();
```

`SketchDocument` contains `atoms`, `bonds`, and `annotations`. Annotation
positions and dimensions use the same document units as the atoms. Bracket
corner keys are `topLeft`, `topRight`, `bottomRight`, and
`bottomLeft`. Chemical operations such as `getMoleculeData()` and
`toFrame()` read the molecular structure. `loadMoleculeData()` starts a
fresh drawing from molecular data.

Rectangles, ellipses, and brackets can include a `rotation` in clockwise
degrees around their centre. Corner labels follow the rotated bracket and
stay upright. The same rotation is used on the canvas and in SVG and PNG.
