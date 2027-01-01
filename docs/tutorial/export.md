# Export and reproducibility

Export is the final concept because it depends on every earlier layer. Before
writing a file, decide whether you want an image of the **scene** or molecular
data from the **pipeline output**.

## Screenshot versus structure

| Output                                                                   | Captures                                                                        | Does not capture                                           |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Screenshot                                                               | Camera, background, representation, lighting, overlays, visible pipeline result | Editable coordinates as molecular data                     |
| XYZ/structure export                                                     | Current pipeline frame and supported properties                                 | Camera angle, lighting, representation                     |
| [TypeScript trajectory export](../api/typescript.md#export-a-trajectory) | All stored frames or a range at a chosen stride, as XYZ or LAMMPS dump          | Scene styling and unapplied edits                          |
| Video                                                                    | A sequence of rendered scene images under a camera/trajectory schedule          | A reusable molecular trajectory unless exported separately |

A screenshot changes when you orbit. An XYZ export does not. Hiding atoms with a
pipeline modifier can affect both because those atoms are no longer in the
rendered/output working frame.

## Export a 3D model

In TypeScript, import `exportFrameToGLB` from
`@molcrafts/molvis-stage/export-gltf`. Call
`await exportFrameToGLB(frame, engine, { styleManager: app.styleManager })`
to get a binary glTF model with the current radii, visibility, colours and
single or multiple bond strokes. Bonds use the theme colour or take each
half's colour from its endpoint. Per-atom colour overrides take precedence.

Periodic bonds use the minimum image unless the bond specifies a lattice
image. A crossing bond appears at both ends, each joined to the corresponding
image across the boundary. Atom positions stay as given in the frame. The
model contains spheres and cylinders and omits screen labels and lighting
effects.

## Save and reopen an editable project

Save a MolVis project to keep the pipeline with the settings of every step.
For example, a 2 × 2 × 2 supercell reopens with eight copies and the slice plane
stays where you placed it. Freeze property keeps its column and reference frame
and reads the values again when the step runs.

A `.molvis.json` project keeps each source frame's blocks, simulation box,
and metadata. Strings, finite numbers, exact 64-bit integers, and JSON
documents survive reopening. This preserves titles, energies, time steps,
and the CIF symmetry operations that **Boundary** uses to recognize a crystal
cell. Older projects without frame metadata still open.

## A reproducible export checklist

Before exporting, record or verify:

1. the source file and active trajectory index;
2. enabled modifiers and their order;
3. current selection if a modifier refers to it;
4. representation, outline, radii, and background for images;
5. camera fit and output resolution for screenshots/video;
6. output format limitations, especially bonds, box, and custom columns.

## Choose the right host

- Use [Web & TypeScript](../interfaces/web/index.md) when export belongs inside a
  web application or automated renderer.
- Use [Python & Jupyter](../interfaces/python/index.md) for scripted snapshots,
  event-driven analysis, and MP4 generation.
- Use [VS Code](../interfaces/vscode/index.md) when editing and saving a workspace
  file is the center of the workflow.

## Browser saves

When you save a structure or Sketch image with the browser’s file picker,
cancelling the picker stops the export. If writing fails, MolVis tries to
abort the write without committing partial data and reports the original
write error even if cleanup fails. Browsers without a picker start a normal
download using the suggested filename.

## Export a Sketch figure

Choose **Open Sketch document** to start from a V2000 MOL or SDF file.
Sketch keeps planar coordinates and lays out 3D structures in 2D. If an
SDF contains several records, Sketch opens the first and tells you that
others were skipped. **Undo** restores the previous drawing, including
its labels and artwork.

To orient a structure before export, use **Select** to drag a box around
the atoms or select bonds. In **More sketch commands**, choose **Rotate
selection…** to enter a clockwise angle in degrees, or flip the group
horizontally or vertically. Flips swap up and down wedges within the group
to preserve the drawn stereochemistry. Each transform takes one undo step.

Use the molecular tools in the left rail to draw the structure, and the
figure tools for labels, colored panels and repeat brackets. Drag a shape
to place it and select it. Use the corner handles to resize and the round
handle to rotate. Double-click a shape to edit its text. For repeat
brackets, enter the corner labels in the properties panel. Choose **No
brackets** to show just those labels. Choose **Export image** in the
command bar to
preview the drawing and trim the outer margin automatically. The export
panel shares crop, dimensions, and transparency controls with Stage
screenshots. Sketch also exports SVG and saves editable
`.molvis-sketch.json` files. Reopen these files from the same menu to
continue editing. In Python,
`Sketch.document()` and `Sketch.load_document()` use the same format.
[Sketch: 2-D structures and figures](sketch.md) lists every tool, option and
keyboard shortcut of the editor.

To repeat a unit, use **Select** to drag a box around its atoms and
bracket. Press Ctrl/Cmd+D to duplicate them together, then drag the
selected copy into place. For multiple copies, use Ctrl/Cmd+C to copy or
Ctrl/Cmd+X to cut, then Ctrl/Cmd+V to paste on the same board. Each copy
keeps the bonds between its atoms and stays disconnected from the original.
Undo reverses the whole paste, including the artwork.

## Insert and copy SMILES in Sketch

Open **More sketch commands** and choose **Insert SMILES…**. Paste a string
such as `CCO` or `c1ccccc1` and choose **Insert**. Sketch places the new
structure beside the drawing. One **Undo** removes the insertion.

Choose **Copy SMILES** from the same menu to copy all molecules, including
their bond orders and charges. A dot separates disconnected components.
Sketch cannot insert quadruple bonds or copy formal charges outside −9 to +9.
If clipboard access is blocked, copy the selected text from the dialog.
SMILES here omits stereochemistry and drawing details such as coordinates,
labels and colors.

## Tutorial complete

You now have a layered model:

```text
source → active frame → modifier pipeline → representation + scene → camera → image
```

Return to this chain whenever a result is surprising. First ask which layer
changed; then consult the matching interface guide or API reference.
