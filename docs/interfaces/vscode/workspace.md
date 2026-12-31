# Stage, Sketch, and the Activity Bar

Stage and Sketch are peer editor tabs. The Activity Bar never hosts a canvas.

- **Stage** — 3D editor tab (`@molcrafts/molvis-stage`)
- **Sketch** — 2D editor tab (`@molcrafts/molvis-sketch`)
- **Page** — the same viewer as Quick look with its interface showing
  (`MolVis: Open Page`), same shell as the web app
- **Files** — workspace molecular files plus recent paths
- **Stage** outline — chain / residue / atom tree of the open Stage
- **Sketch** outline — atoms and bonds of the open Sketch

Opening a molecular file in the text editor or reading it in the background
leaves open Stage and Sketch tabs unchanged. To add a source to Stage or
replace the current Sketch drawing, use **Open Stage**, **Open Sketch**, or
**Files**. Use **Quick look** to inspect the file beside its text.

## Files

The Activity Bar **Files** view scans the workspace for molecular formats and
keeps a Recent section. Click a coordinate/trajectory file to open Stage; click
a `.mol` / `.sdf` file to open Sketch. The view title bar has **Open
Structure…** (picker, routed by format) and **Refresh**. Right-click a row for
Quick look.

Empty workspace: **Open Structure…** from the welcome.

## Open Stage

- Click a non-MOL/SDF file in **Files**
- **MolVis: Open Structure…** (non-sketch formats)
- Explorer → **MolVis: Open Stage**
- **MolVis: Open Stage** (empty tab, or the active editor if it is molecular)

The Stage tab owns the 3D canvas. Its outline appears in the Activity Bar
after a frame loads.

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

After a tab loads a molecule, the matching outline lists hierarchy (Stage) or
atoms/bonds (Sketch). Click a node to select those atoms on that tab.

## Related commands

| Command | Role |
|---------|------|
| Quick look | 3D peek beside the source file |
| Quick look (Sketch) | 2D peek beside a MOL/SDF file |
| Open Structure… | Pick a file; Stage or Sketch by format |
| Reload View | Rebuild the active Stage or Sketch tab |

In a split editor, **Save** and **Reload View** affect only the active MolVis
tab, including Sketch Quick look. Other visible tabs keep their edits and
camera positions. Neither command changes a document when another editor is
active.

**Reload View** reads the most recently opened molecular file in a reused
Stage or Sketch tab. Adding an STL overlay keeps that file as the reload
source. If you open an STL by itself, **Reload View** reads the STL.

Continue with [configuration](configuration.md).
