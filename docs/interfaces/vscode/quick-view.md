# Quick look

Quick look treats a molecular file as the VS Code document. It is the right
surface for inspecting or editing one workspace resource while preserving
normal editor tabs. Save does not write to that file; use **Export** instead.

## Open as a custom editor

Right-click a supported file in Explorer and choose **Open With… → Quick
look**. Text structures include PDB, XYZ, CIF, LAMMPS data/dump, SDF/MOL, Cube,
CHGCAR, GRO, MOL2, XSF, and POSCAR variants. DCD, TRR, XTC, and STL files open in
the binary Quick look editor by default.

Both editors start with the canvas alone. Choose **Show controls** to reveal
the full interface in that tab without reloading the file or changing other
tabs. To start new tabs with controls visible, set `molvis.defaultViewer` to
`page`. The default is `quickLook`.

Choose **Configure default editor for…** if a format should normally open in
MolVis instead of the text editor.

## Open beside text

Run **Quick look** from the Explorer context menu, the editor title button, or
Command Palette. The extension opens a **3D** viewer column while leaving the
source text visible. Use this when you want to edit text and reload the
molecular result without changing the default editor association.

Quick look is not a separate viewer — it is the full shell with its interface
hidden. **Show controls** on the canvas, or **Open in Page** in the tab title,
reveals the interface in the same tab: the scene, the camera and the parsed
frame all stay as they are, and the file is never read twice.

## Sketch Quick look (2D)

Right-click a `.mol` / `.sdf` file → **Quick look (Sketch)** for a
lightweight **2D** peek. For a longer 2D session, use **MolVis: Open Sketch**.

| Surface             | Engine                      | Use when                                |
| ------------------- | --------------------------- | --------------------------------------- |
| Quick look (Stage)  | 3D canvas, interface hidden | Inspect coordinates / trajectory / cell |
| Quick look (Sketch) | 2D sketch                   | Peek or edit a connection table         |
| Stage               | 3D editor tab               | Longer 3D session                       |
| Sketch              | 2D editor tab               | Longer 2D session                       |

Large local MOL and SDF files use the same [16 MiB preview as Open Sketch](workspace.md#open-sketch).
Choose **Quick look** (3D) to stream the collection from 16 MiB onward.

Sketch Quick look reads the first V2000 MOL/SDF connection table. It keeps
the drawing’s x and y coordinates, formal charges (including `M  CHG`),
single, double and triple bonds, and up/down wedges on single bonds.

A malformed bond, a self-bond, a duplicate or an unsupported bond type
or stereo code leaves the board empty and reports the problem in VS Code.
For example, aromatic bonds need explicit single and double orders. Other
formats open an empty board. A failed replacement clears the previous
drawing and its outline.

## Save semantics

Ctrl/Cmd+S invokes `MolVis: Save` while a MolVis editor is active.

In **Sketch** and **Quick look (Sketch)**, Save reports that it cannot update
the source document. The drawing stays open and edits remain unsaved. Use
**Save Sketch document** to export an editable `.molvis-sketch.json` copy or
**Export image…** to create an image. Neither action marks the source as saved.

In the 3D editors, Save commits your edits to the scene in memory and ends the
undo history. It does not write a file, so the source on disk stays as it was.

To write a structure file, right-click the canvas, choose **Export** and a
format, then pick a name in the VS Code save dialog. The export holds the
molecular data of the current frame, including edits you have not committed. It
leaves out the camera and the representation.

The `●` in the tab title marks edits that are not committed to the scene yet.
It disappears after Save even though nothing was written to disk. Export before
closing the tab or running **MolVis: Reload View**, because both discard edits
that exist only in memory.

Use **MolVis: Reload View** after an external program changes the source file.

Continue with [Stage and Sketch](workspace.md).
