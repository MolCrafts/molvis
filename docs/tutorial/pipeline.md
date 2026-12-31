# The modifier pipeline

The **pipeline** is an ordered transformation from loaded source data to the
frame that MolVis renders. It makes data operations visible, reorderable, and
undoable instead of hiding them in one-off UI actions.

## Read a pipeline from top to bottom

Consider this sequence:

```text
DataSource → Slice → ExpressionSelect → ColorByProperty → rendered frame
```

Each modifier receives the previous modifier's output. Reordering therefore
changes meaning. Selecting atoms before slicing can preserve a named selection
that includes atoms later removed from view; slicing first limits what the
expression can see.

## Source versus derived frame

The DataSource modifier owns the original structure or trajectory. Later
modifiers operate on working frames. This gives MolVis two useful guarantees:

- disabling or deleting a modifier can recover upstream data;
- exporting the rendered result does not require overwriting the original file.

The scene is rebuilt from the active pipeline output. Representation remains a
global visual setting outside the molecular data path, so changing from
wireframe to spacefill does not insert a modifier.

## Multiple data sources

MolVis models multi-file scenes as **several DataSources** composed at the head
of the pipeline (not an OVITO-style “Combine datasets” modifier).

| Concept         | Meaning                                                                                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Primary**     | First enabled DataSource. **Replace primary…** overwrites it (and its trajectory). Open / reset starts with an **empty pipeline** — no ghost Empty Scene row.                                  |
| **Add source…** | Augment: extra sources compose into one working frame.                                                                                                                                         |
| **Enable**      | Checkbox mutes a source without deleting it.                                                                                                                                                   |
| **Group**       | Sources added with a `group` (Python: `add_data_source(..., group="runs")`) are alternatives: ticking one unticks the others and the timeline follows it. `append_frame(source=id)` grows one. |
| **Frame index** | Length-1 sources **broadcast** on every scrub. Multi-frame sources must share the same length as the timeline max; unequal multi-frame lengths error (not silent clamp).                       |

**Compose merge (augment):** same-name blocks must share row counts and
structural shapes. Columns union with later sources winning duplicate keys.
When a length-1 topology is paired with a trajectory, atom IDs align the rows:
coordinates, velocities and forces come from the trajectory, while shared
identity/topology fields come from the topology. Columns unique to either
source are retained. The first time-varying source's box takes precedence over
broadcast boxes; otherwise the first available box wins.

Frame metadata is retained. Time-varying metadata overrides broadcast metadata;
within either group, the later source wins. **Extend** concatenates atoms and
bonds, adds atom `source_id`, and rebases bond endpoints. It retains metadata
from all sources, with the first source winning conflicts (also used for the
box). Extend is a separate loader path from scrub-time composition.

Column copies preserve primitive storage widths, bool/string values and per-row
shapes. Missing extension-column rows default to zero, false or an empty string;
missing coordinates and incompatible column shapes are errors. A transformation
that cannot retain complex values, nullable data or precision/target attributes
fails explicitly. Whole-block projection uses MolRS's native copy and preserves
those attributes.

Removing the last DataSource leaves the pipeline empty. Compose with zero
sources is an empty Frame. Sketch or optimize commit creates a memory
primary when none exists.

## Common modifier categories

Add-menu groups are one-word nouns (Source / Selection / Modification /
Color / Structure / Visualization / Analysis). Search the catalog to
reach an item — Wrap PBC is a pipeline flag under Modification, not a
step you add.

| Group         | Examples                                                                                                                                                                                     | Effect                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Selection     | Expression select, Clear / Invert / Select type / Expand / Select overlapping, Hide selection                                                                                                | Create or act on a selection set         |
| Modification  | Slice, Wrap PBC, Affine, Replicate, Unwrap, Smooth trajectory, Compute/Freeze property, Edit types, Delete selected, Hide hydrogens, Add hydrogens, Generate 3D conformer, Optimize geometry | Edit topology or coordinates             |
| Color         | Color by property, Color by type, Assign color                                                                                                                                               | Per-atom color                           |
| Structure     | Steinhardt order, Solid–liquid                                                                                                                                                               | Local structure → atom columns (molrs)   |
| Visualization | Create bonds, Bonds, Simulation cell, Isosurface, Volume cloud, Vector field, Molecular surface, Coordination polyhedra, Generate trajectory lines                                           | Scene visuals                            |
| Analysis      | Displacement vectors                                                                                                                                                                         | Pipeline property compute that feeds viz |

A drawn molecule or a SMILES string enters the pipeline flat (x and y in Å,
z = 0) with only the hydrogens it states. **Add hydrogens** caps open
valences, **Generate 3D conformer** embeds the molecule in 3D from its bonds
(each separate molecule stays where it was drawn), and **Optimize geometry**
relaxes it under UFF or MMFF94 on the compute worker. Listed in that order,
they turn every drawing into a 3D molecule.

Chart-only analyses (RDF, MSD, histograms, Rings, bond distributions, …) stay
in the **left Compute** panel — same iron law as before; they are not Add-menu
items.

A modifier that cannot run on the current frame is skipped, and the status bar
says why. For example, an expression selection that names a column the frame
lacks (`charge > 0` on a file without charges) reports the column and where it
sits in the expression instead of selecting nothing.
`selection.select_by_expression` over RPC returns the same message as an error.

## Selection expressions

Expression selections (the Select panel, **Expression select**, **Select**)
and **Compute property** use the molrs selection language, the one molpy's
`mp.core.Selection` uses: the same text selects the same atoms in the browser
and in Python. Column names are the frame's own.

| Expression                                           | Selects                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| `name CA CB`, `res_name ALA GLY`, `name C*`          | one of the listed values; `*` / `?` wildcards                       |
| `res_id 1:10 15`, `index 0:99`                       | numbers or row positions, `lo:hi` inclusive                         |
| `element C Cl`                                       | species, from `element` or `atomic_number`                          |
| `charge < 0`, `sqrt(x^2 + y^2) <= 3`, `name == "CA"` | comparisons of arithmetic                                           |
| `a and b`, `a or b`, `not a`, `( … )`                | logic                                                               |
| `within 5 of a`, `bonded a`, `byres a`, `bymol a`    | neighbourhood (Å, minimum image), bonds, whole residues / molecules |
| `$Alpha`                                             | a selection an earlier pipeline modifier named                      |

**Compute property** evaluates the same language to a number per atom
(`sqrt(x^2 + y^2)`; a condition counts 1). A formula the frame cannot answer
fails validation; it is never written as zeros.

**Coordinates:** Simulation cell → Wrap sets a post-compose policy (as
deposited / wrap atoms / wrap molecules / unwrap trajectory). Draws consume the
post-policy frame; CHGCAR/CUBE grids are not rewritten by this policy.

**Iron law:** only steps that change the canvas belong in the pipeline. Charts
and pure numerical analyses (RDF, MSD, spectra, Rings, …) live in the **left
Compute** panel, driven by the molrs compute catalog plus product entries.

**Left compute / right draw:** analysis-nature pipeline modifiers (Steinhardt,
solid–liquid, molecular surface, vector field, isosurface, …) open the **left**
panel for algorithm parameters when added or selected. The pipeline bottom pane
shows **drawing** parameters only (colors, isovalue, opacity, scale). Pure
Analysis tools that can also paint the scene (e.g. Cluster) expose a button to
**add a right-side** Color by Property (or similar) modifier.

Full OVITO ↔ MolVis gap table (and backlog):
[OVITO parity](../development/ovito-parity.md).

Visual elements such as **Particles** and **Cartoon** auto-attach when a file
loads.

**Cartoon** draws protein chains as ribbons, and DNA and RNA strands as a
ribbon with the rings of each base. Helices and strands are the ones the file
states (PDB `HELIX` / `SHEET`, mmCIF `struct_conf` / `struct_sheet_range`); for
a file that states none they are computed from the backbone with DSSP.

Use the eye control to mute a modifier without deleting its configuration.
Drag to reorder. Use Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z to undo and redo command
history.

## A prediction exercise

Imagine selecting `element O`, assigning those atoms red, then hiding the same
selection. The color modifier still runs, but its result is invisible because a
later modifier removes the target atoms. Moving Hide selection above Assign
color means the color modifier receives no selected oxygen atoms.

## Checkpoint

Given two modifiers, you should be able to ask which one receives the other's
output. Next, add time by learning how a [trajectory](trajectory.md) supplies a
different source frame at each index while reusing one pipeline definition.
