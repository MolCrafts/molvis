# Selection and interaction mode

A **selection** is persistent state containing atom and bond identifiers. An
**interaction mode** decides what a pointer gesture means. These are separate:
changing mode does not automatically clear the selection.

## Why modes exist

The same left-click cannot safely mean “orbit”, “select an atom”, “place a new
atom”, and “add a measurement anchor” at the same time. MolVis therefore makes
one mode active:

| Key | Mode | Pointer intent |
|---|---|---|
| `1` | View | Move the camera |
| `2` | Select | Update atom/bond selection |
| `3` | Edit | Stage topology edits |
| `4` | Manipulate | Transform a selected group |
| `5` | Measure | Place distance/angle/dihedral anchors |

The View mode is the safe fallback. Small embeds can enable only View and
Select, preventing edit or manipulation commands from being entered at all.

## Add a bonded atom or change a bond order

In Edit mode (`3`), drag from an atom into empty space. Undo removes the bond
and the new atom together. Redo restores both. If bond creation fails, Stage
removes the new atom and keeps your selection and undo history. If Undo fails,
Stage restores the edits it already reversed so you can retry.

In Edit mode, choose a bond order from the right-click menu and drag from one
atom to another. If the atoms are already bonded, dragging in either direction
changes the existing bond’s order in one undoable step. Repeating the same
order or releasing on the starting atom leaves the structure and undo history
unchanged.

## Measure a moving structure

Press `5` and click two atoms for a distance, a third for an angle, and a
fourth for a dihedral. You can step through a trajectory between clicks.
The readings and distance labels follow the atoms as they move, including
after undo. Each dashed line ends at the nearest periodic image used for the
reading. Right-click to choose units and precision.

If an atom disappears, only measurements that used it are removed. Press
Escape once to end the current chain and start another while keeping the
readings. Leaving Measure mode clears them.

## Try a restricted viewer

Click the viewer, press `2`, then click an atom. Hold Shift to extend the
selection with another atom, bond, or ribbon residue. Shift-clicking a selected
item or empty space leaves the selection unchanged. Ctrl/Cmd-click toggles
membership even when Shift is held. Press `1` to return to camera
navigation; the selected identifiers remain selected.

```molvis {format="xyz" controls="view mode context-menu" modes="view select" mode="view"}
5
name=methane Connct="[0,1,0,2,0,3,0,4]"
C  0.000  0.000  0.000
H  0.629  0.629  0.629
H -0.629 -0.629  0.629
H -0.629  0.629 -0.629
H  0.629 -0.629 -0.629
```

## Copy or download measurements

In the web app, switch to **Measure** and click two atoms for a distance,
a third for an angle, and a fourth for a dihedral. In **Measurements**, choose
the distance and angle units, then use **Copy CSV** or **Download CSV**
(`measurements.csv`). Both actions are disabled while the table is empty.

The CSV follows the table order. Each row contains the type, a quoted list
of atom indices in click order, the numeric value at the displayed precision,
and its unit (Å, nm, pm, ° or rad). Export before starting a new set of
measurements or leaving Measure mode.

## Select by atom columns

In Select mode, enter a JavaScript expression such as
`atom.charge < 0 && atom.res_name === 'HOH'` to select negatively charged
atoms in water residues. Use the column names from your file. Brackets
work for names containing punctuation, as in `atom["Displacement.X"] > 1`.

Names mean the same here and in the pipeline's **Expression select**:

| Name | Meaning |
|---|---|
| `id`, `index`, `atom.atomId` | The atom's zero-based row, which is its ID on the canvas |
| `element`, `atom.element` | The displayed symbol, from the atomic number when available |
| `x`, `y`, `z`, `atom.x`, … | The current position |
| `columns["name"]` | The value stored in the file's column, whatever its name |
| `atom.name` | The column of any other name, such as `atom.charge` or the file's `atom.id` |

A valid expression can select zero atoms. Reading an unknown name such as
`elment` or a missing column such as `atom.chrage` raises an error naming
it. A failed live selection leaves the previous selection in place.

## Selection is data for later operations

Selection by itself does not remove or recolor atoms. It supplies a target to
commands and modifiers. For example, a later pipeline modifier can hide the
selected atoms or assign them a fixed color. Manipulate mode can translate the
same set as a rigid group. Python event handlers can receive the selected atom
IDs without polling.

## Download the selected rows

In the application's **Select** panel, open **Atoms** or **Bonds** in the data
inspector. A bond appears when both endpoints are selected. Click a column
heading to sort, then choose **Download table** to save all matching rows in
that order, including rows outside the scroll area. Numeric sorts put NaNs last
in both directions.

`atoms.csv` contains the zero-based frame row index and every displayed atom
column at its original precision. `bonds.csv` contains `index`, `i`, `j`, and
`order`. If no rows match, the CSV contains just the header.

## Select atoms by column

Add **Expression select** to the [pipeline](pipeline.md). MolVis evaluates a
JavaScript expression for each row of the current `atoms` block. For example,
`charge > 0.5 && type === '2'` selects atoms with a positive charge above
0.5 and a string type of `2`. Place the selector after **Compute property**
to use its output, for example `atom["height squared"] > 4`.

- Use scalar columns directly, such as `mol_id === 7`. Use `atom["name"]`
  for names with spaces, punctuation or reserved words. For a raw column
  that shares a name with an atom alias, use `columns["name"]`.
- `x`, `y`, `z` are coordinates, with `xu`, `yu`, `zu` as a fallback.
  `element` and `atom.element` use the atomic number to determine the symbol
  when available. Use `columns["element"]` for the original label.
  Coordinates and other columns work without species.
- `id`, `index` and `atom.atomId` mean the zero-based row at this pipeline
  step. Use `atom["id"]` for the file's atom ID or `columns["atomId"]`
  for a column literally named `atomId`.

Integers compare with ordinary numbers. Values outside JavaScript's safe
integer range stay exact as `BigInt`. Null cells give `null`. Reading an
unknown name reports the name and the available scalar columns. Standard
helpers such as `Math.abs` and `Number.isFinite` work in expressions.
Browser globals such as `window.name` never supply missing values.

## Filter atoms and preserve frame data

**Delete Selected** and **Hide Selection** remove the selected atoms from the
frame passed to later steps. **Hide Hydrogens** does the same for hydrogen
atoms. The remaining atoms keep their IDs and properties. Bonds, angles,
dihedrals and impropers survive only when all their atoms remain. An
out-of-range atom index in a topology row raises an error.

The simulation cell, volumetric grids, residue tables and frame metadata
stay available even if no atoms remain. For example, you can hide all the
atoms in a CUBE file and still display its density with **Isosurface**.

## Select exact atom IDs

For the methane above, `app.execute("select_atoms", { ids: [1, 3] })` selects
two hydrogens. The `selection.select_atoms` RPC accepts the same list in
`ids`. This replaces the previous atoms and clears selected bonds in one
`selection-change` event. Repeated IDs count once and `[]` clears the selection.
Use non-negative integer IDs from the current scene. If an ID is invalid or
missing, the error identifies it and the previous selection stays intact.

## Delete a selection

In **Select** mode, press **Delete** or **Backspace** with the pointer over
the canvas or the canvas focused. MolVis removes the selected atoms, all
bonds attached to them, and any other selected bonds. To cut a bond and
keep both atoms, select only the bond.

The active selection clears. **Ctrl/Cmd+Z** restores the whole edit and
**Ctrl/Cmd+Y** repeats it. The shortcut requires a viewer with **Edit**
enabled.

## Move and rotate a selection

Press `4` to enter Manipulate. Drag a selected atom to move the group in
the screen plane, or use `G` for translation arrows and `R` for rotation
rings. Press Escape during a drag to cancel it.

Each completed drag or change to an Euler angle in the panel takes one
Undo step. Undo and Redo move the original atoms and update their bonds,
even if you have since selected other atoms.

## Checkpoint

Be able to distinguish “which atoms are selected?” from “what will the next
click do?”. The first is selection state; the second is mode. The
[modifier pipeline](pipeline.md) is where selection can become an explicit,
reproducible data transformation.
