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

## Try a restricted viewer

Click the viewer, press `2`, then click an atom. Hold Shift to extend the
selection and Ctrl/Cmd to toggle membership. Press `1` to return to camera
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

## Selection is data for later operations

Selection by itself does not remove or recolor atoms. It supplies a target to
commands and modifiers. For example, a later pipeline modifier can hide the
selected atoms or assign them a fixed color. Manipulate mode can translate the
same set as a rigid group. Python event handlers can receive the selected atom
IDs without polling.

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

## Checkpoint

Be able to distinguish “which atoms are selected?” from “what will the next
click do?”. The first is selection state; the second is mode. The
[modifier pipeline](pipeline.md) is where selection can become an explicit,
reproducible data transformation.
