# Stage, Sketch, and the Activity Bar

Stage and Sketch are peer editor tabs. The Activity Bar never hosts a canvas.

- **Stage** — 3D editor tab (`@molcrafts/molvis-stage`)
- **Sketch** — 2D editor tab (`@molcrafts/molvis-sketch`)
- **Page** — the same viewer as Quick look with its interface showing
  (`MolVis: Open Page`), same shell as the web app
- **Files** — workspace molecular files plus recent paths
- **Stage** outline — chains, residues, and atoms in Stage or Quick look
- **Sketch** outline — atoms and bonds in Sketch or Quick look (Sketch)

Opening a molecular file in the text editor or reading it in the background
leaves open Stage and Sketch tabs unchanged. To add a source to Stage or
replace the current Sketch drawing, use **Open Stage**, **Open Sketch**, or
**Files**. Use **Quick look** to inspect the file beside its text.

## Files

The Activity Bar **Files** view lists molecular files as you expand workspace
folders and keeps a Recent section. Each folder shows its subfolders followed
by the first 2,000 molecular files in name order. If more files match, a row
shows how many remain. Expand any range below that count, such as
**Files 2001–4000**, to see those files without rereading the folder.

A `.mrec` directory counts as one file and follows directory ignore rules
from its parent and ancestors. A packed `.mrec.zip` follows file rules.
The view refreshes when you create or delete a store.

Click a coordinate/trajectory file to open Stage; click
a `.mol` / `.sdf` file to open Sketch. The view title bar has **Open
Structure…** (picker, routed by format) and **Refresh**. Right-click a row for
Quick look.

The workspace tree applies each directory's `.gitignore` in order. Only a
`#` in the first column starts a comment. For example, `\#a.xyz` hides
`#a.xyz`, and `keep\*.xyz` hides the literal filename `keep*.xyz` while
leaving `keep1.xyz` visible. A reversed range such as `[z-a]` skips only
that rule.

**Recent** follows files and folders you rename or move in VS Code. Entries
keep their order. If two entries end up at the same path, only the more
recent one remains. Deleting a file or folder in VS Code removes its entries
from **Recent**.

Empty workspace: **Open Structure…** from the welcome.

## Open Structure

Run **MolVis: Open Structure…** from the Command Palette or the **Files** view.
On Windows and Linux, choose **Open File** for a file (including a packed
`.mrec.zip` store) or **Open .mrec Folder** for a directory store. On macOS,
one dialog accepts both. For a directory store, select the `.mrec` folder
itself. If you choose another folder, MolVis names it in a warning and opens
nothing.

The **All** filter includes STL meshes and LAMMPS `.dump.local` overlays.
VS Code matches the final `.local` extension, so you may see other
`.local` files too.

## Open Stage

- Click a non-MOL/SDF file in **Files**
- **MolVis: Open Structure…** (non-sketch formats)
- Explorer → **MolVis: Open Stage**
- **MolVis: Open Stage** (empty tab, or the active editor if it is molecular)

The Stage tab owns the 3D canvas. Its outline appears in the Activity Bar
after a frame loads.

From the Command Palette, **MolVis: Open Stage** and **MolVis: Open Page**
load the active text or custom editor only if MolVis recognizes its file.
With a file like `README.md` active, either command opens an empty tab or
reveals the existing one without asking for a format or changing **Recent**.
A file selected explicitly in Explorer or **Files** takes precedence and can
still prompt for a format.

## Open Sketch

- Click a `.mol` / `.sdf` file in **Files**
- **MolVis: Open Sketch**
- Explorer → **MolVis: Open Sketch**

The Sketch tab owns the 2D canvas. Its outline appears in the Activity Bar
after a molecule loads.

**Files** and **Quick look (Sketch)** preview the first V2000 connection
table in a MOL or SDF file. At 16 MiB, Stage starts streaming these files.
Sketch reads only the first 16 MiB of a local file. For larger files, the
first table must fit in that preview, including its `M  END` line.

If a virtual file provider requires a whole-file read, Sketch accepts files
smaller than 512 MiB. For larger collections, open a local copy or extract
the first molecule into a separate MOL file.

## Outlines

Each outline follows the tab that most recently loaded or updated a molecule
or received focus. For example, if you open **Quick look (Sketch)** beside
**Sketch**, click a bond in the outline to select its atoms in the preview.
Focus the Sketch tab to see and select from its own outline again.

Closing a tab or clearing its molecule removes only its outline. If that
outline was showing, the most recent remaining one takes its place. The
outline disappears when no matching tab has a molecule.

In **Stage**, clicking an atom, residue, or chain replaces the current atom and
bond selection with the atoms in that node that are on the canvas, and clears
it if none are. In a flat outline, click **Atoms** to select the whole frame,
including atoms beyond the list limit.

## Related commands

| Command             | Role                                               |
| ------------------- | -------------------------------------------------- |
| Quick look          | 3D peek beside the source file                     |
| Quick look (Sketch) | 2D peek beside a MOL/SDF file                      |
| Open Structure…     | Open a file by format or a `.mrec` folder in Stage |
| Reload View         | Rebuild the active Stage or Sketch tab             |

In a split editor, **Save** and **Reload View** affect only the active MolVis
tab, including Sketch Quick look. Other visible tabs keep their edits and
camera positions. Neither command changes a document when another editor is
active.

**Reload View** reads the most recently opened molecular file in a reused
Stage or Sketch tab. Adding an STL overlay keeps that file as the reload
source. If you open an STL by itself, **Reload View** reads the STL.

Continue with [configuration](configuration.md).
