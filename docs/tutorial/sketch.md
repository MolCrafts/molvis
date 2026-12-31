# Sketch: 2-D structures and figures

**Sketch** is the 2-D editor of MolVis. It stands apart from the chain built on
the previous pages: a drawing has no scene, no camera and no pipeline. It is a
**Sketch document**, which holds atoms and bonds with 2-D coordinates together
with **figure objects**: text labels, rectangles, ellipses and repeat brackets.
This page lists the controls of the editor and what each one changes in that
document.

## The editor layout

| Region                                               | Contents                                                                                                                                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command bar, above the drawing                       | **Open Sketch document**, **Save Sketch document**, **Export image**, **Undo**, **Redo**, **Figure properties**, and a menu that holds **Clear**                                                                 |
| Tool rail, on the left                               | Three groups: View (**Select**, **Pan**), Molecule (**Bond**, **Chain**, **Ring**, **Atom**, **Charge**, **Stereo**, **Erase**) and Figure (**Text**, **Rectangle**, **Circle or ellipse**, **Repeat brackets**) |
| Options bar, between the command bar and the drawing | The options of the active tool, or of the selected figure object                                                                                                                                                 |
| Zoom controls, lower-right corner of the drawing     | **Zoom out**, the zoom level, **Zoom in** and **Fit**                                                                                                                                                            |
| Properties panel, on the right                       | Labels, geometry and stroke of a figure object, opened with **Figure properties**                                                                                                                                |

The Bond and Ring buttons and the three figure shapes carry a menu of variants.
Hold the button, or focus it and press Alt+Down, to open the menu. The Ring menu
contains the fragment library, grouped as Groups, Rings and Fused rings.

## Draw the structure

| Tool   | Default input                            | What changes                                                                                                               |
| ------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Bond   | Drag from an atom or from empty canvas   | One bond of the order chosen in the options bar, ending on a carbon atom at a fixed length or on the atom the drag reaches |
| Chain  | Drag from an atom or from empty canvas   | A zig-zag of carbon atoms joined by single bonds of fixed length, with 120° internal angles                                |
| Ring   | Click empty canvas, an atom or a bond    | A ring of 3 to 8 members, or a benzene ring: free-standing, attached at the atom, or sharing the bond                      |
| Atom   | Click empty canvas or an atom            | A new atom of the chosen element, or the element of the clicked atom                                                       |
| Charge | Click an atom                            | The formal charge, raised or lowered by one                                                                                |
| Stereo | Click a single bond                      | A solid wedge, a hashed wedge, or no stereo mark                                                                           |
| Erase  | Click an atom, a bond or a figure object | The object is removed                                                                                                      |

A chain needs at least two bonds: a longer drag adds segments, and a drag
shorter than two bond lengths draws nothing. A fragment chosen from the Ring
menu is placed by a click on empty canvas or on an atom.

The Atom tool offers C, H, N, O, S, P, F, Cl, Br, I and `*` in the options bar,
and the remaining elements through its element picker. `*` marks an attachment
point. A formal charge is drawn as a ringed sign after the atom label.

The end of a new bond snaps to a nearby atom. Drag it toward an atom label to
connect to that atom; near figure text, the free end stops at the edge of the
text.

**Drawing color** in the options bar is an override, not a tool. While it is
enabled, the Atom, Bond, Chain, Ring, Charge and Stereo tools color the atoms
and bonds they create or touch. While it is disabled, atoms and bonds take the
element and theme colors. Changing it while atoms or bonds are selected recolors
or resets the selection as one undo step.

## Select, move and edit

| Action               | Default input                                                      | What changes                                                                                            |
| -------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Select               | Click an atom, a bond or a figure object with **Select**           | The selection is replaced by that object                                                                |
| Extend the selection | Shift+click                                                        | The object is added to the selection or removed from it                                                 |
| Marquee              | Drag from empty canvas with **Select**                             | Atoms inside the rectangle, bonds between them and figure objects that lie entirely inside are selected |
| Move                 | Drag a selected object                                             | Selected atoms and figure objects move; position-locked figure objects stay                             |
| Cycle the bond order | Click a bond that is already selected, with **Select** or **Bond** | single → double → triple → single                                                                       |
| Edit an atom label   | Double-click an atom with **Select**                               | The display text of the atom                                                                            |
| Delete               | Delete or Backspace                                                | The selection is removed                                                                                |

An atom label is saved with Enter or a click outside the field, and left
unchanged with Escape. Clearing the text restores the element symbol. A custom
label changes only what is displayed; use **Atom** to change the element. Custom
labels are stored in the document and drawn in exported images.

When a single bond, or the carbon atom at its free end, is the only selection,
dragging it onto an atom label joins the bond to that atom.

Every edit is one step of the history. **Undo** and **Redo** apply to the
structure and to the figure objects alike.

## Add figure objects

| Tool              | Variants                                                | Shortcut |
| ----------------- | ------------------------------------------------------- | -------- |
| Text              | None                                                    | `T`      |
| Rectangle         | Rectangle, Rounded rectangle                            | `R`      |
| Circle or ellipse | Ellipse, Circle                                         | `O`      |
| Repeat brackets   | Square brackets, Parentheses, Curly braces, No brackets | None     |

Drag to place a shape; a click places it at its default size. Hold Shift while
dragging to make the width and the height equal. Sketch selects the shape on
release and returns to **Select**. With **Lock figure tool** (`Q`) the figure
tool stays active for repeated placement.

A shape that is the only selection shows a handle at each corner and one round
handle. Drag a corner to resize the shape and the round handle to rotate it.
Hold Shift to keep the proportions while resizing, or to snap the rotation to
steps of 15°. A rectangle is picked by its outline, so a drag that starts
inside it draws a marquee.

For a selected shape the options bar offers **Stroke color**, **Stroke width**,
**Rotate 90° clockwise**, **Duplicate figure**, **Lock position** and **Delete
figure**. Rectangles and ellipses add **Fill color** and **Shape fill**;
brackets add **Bracket style**. The properties panel holds the label, its font,
size and style, the position, size and rotation, and the stroke and fill. Its
edits take effect as they are made.

Text is typed on the canvas:

- With the Text tool, click the canvas to start a label. With **Select**, a
  double-click on empty canvas does the same.
- Double-click a figure object, or select it and press Enter, to edit its text
  in place.
- Enter inserts a line break. Escape, Ctrl/Cmd+Enter or a click outside the
  field finishes the edit. A text label left empty is removed.
- The label of a shape moves with the shape.

Repeat brackets take up to four corner labels, entered in the properties panel.
With **No brackets**, the bracket strokes are not drawn and only the corner
labels that have text remain.

## Navigate the drawing

| Action | Default input                                                          | What changes                                                                 |
| ------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Zoom   | Mouse wheel, or **Zoom in** and **Zoom out**                           | The scale of the drawing on screen                                           |
| Pan    | Hold Space and drag, drag with the middle button, or drag with **Pan** | The part of the drawing in view                                              |
| Fit    | **Fit** or Shift+1                                                     | Scale and position, so that the structure and all figure objects are in view |

None of these operations changes the document.

## Keyboard shortcuts

The shortcuts act while the drawing has keyboard focus; a click on the drawing
gives it focus.

| Key                                           | Action                                                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Ctrl/Cmd+Z                                    | Undo                                                                                                                         |
| Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y                | Redo                                                                                                                         |
| Delete or Backspace                           | Delete the selection                                                                                                         |
| Escape                                        | Clear the selection; return to **Select** from a figure tool, **Pan** or **Erase**; otherwise cancel the gesture in progress |
| `1`, `2`, `3`                                 | Bond order of the bonds drawn next                                                                                           |
| `B`, `C`, `N`, `O`, `H`, `P`, `S`, `F`, `I`   | Choose the element and switch to **Atom**                                                                                    |
| `C` `L`, `B` `R`, `S` `I` in quick succession | Choose Cl, Br or Si and switch to **Atom**                                                                                   |
| `A`                                           | **Atom**                                                                                                                     |
| `V`                                           | **Select**                                                                                                                   |
| `E`                                           | **Erase**                                                                                                                    |
| `T`                                           | **Text**                                                                                                                     |
| `H`, `R`, `O`                                 | **Pan**, **Rectangle**, **Circle or ellipse**, while **Select**, **Pan**, **Erase** or a figure tool is active               |
| `Q`                                           | Lock or unlock the figure tool                                                                                               |
| Shift+1                                       | Fit the whole drawing                                                                                                        |
| Enter                                         | With **Select**: edit the text of the selected figure object, or the label of the single selected atom                       |
| Ctrl/Cmd+D                                    | Duplicate the selected figure objects                                                                                        |
| Space, held                                   | Pan while dragging                                                                                                           |
| Alt+Down, on a tool button with variants      | Open the menu of variants                                                                                                    |

`H` and `O` are element keys as well. While a molecular drawing tool is active
they choose hydrogen and oxygen; in **Select**, **Pan**, **Erase** and the
figure tools they choose **Pan** and **Circle or ellipse**.

## Save, reopen and export

**Save Sketch document** writes the drawing as `drawing.molvis-sketch.json`.
**Open Sketch document** replaces the drawing with a saved one and fits it to
the view; the replacement is one undo step.

**Export image** opens a preview of the complete drawing with **Auto crop**
applied. **Clear crop** keeps the whole image, and a drag on the preview, or
**Manual crop**, sets the crop by hand. The file format is PNG, SVG, JPEG or
WebP. The preview and the exported file use white paper and dark ink in both
editor themes; **Transparent background** removes the paper, except in JPEG.
Colors assigned to individual atoms, bonds and figure objects are kept, and the
selection, hover and gesture feedback of the editor is not part of the image.
[Export and reproducibility](export.md#export-a-sketch-figure) places this
dialog next to the Stage screenshot export.

## The document in code

A Sketch document contains `atoms`, `bonds` and `annotations`. The positions
and sizes of annotations use the same document units as the atom coordinates.
The corner labels of a bracket are keyed `topLeft`, `topRight`, `bottomRight`
and `bottomLeft`. Rectangles, ellipses and brackets can carry a `rotation` in
clockwise degrees around their center; corner labels follow a rotated bracket
and stay upright, on the canvas and in exported images.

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

`loadSketchDocument` and `loadMoleculeData` start a new history, whereas
opening a file in the editor is an undoable edit. `getMoleculeData()` and
`toFrame()` read the molecular structure without the figure objects. In Python,
`Sketch.document()` and `Sketch.load_document()` read and write the same format.

## Checkpoint

If a drawing looks different after zooming, panning or changing the editor
theme, ask whether the **document** changed or only its view. Only tools,
options and the properties panel change the document, and each of their edits
is one step that **Undo** reverses.

The interface guides describe where Sketch runs:
[Web & TypeScript](../interfaces/web/index.md),
[Python & Jupyter](../interfaces/python/index.md) and
[VS Code](../interfaces/vscode/index.md).
