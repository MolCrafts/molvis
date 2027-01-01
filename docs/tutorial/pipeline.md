# The modifier pipeline

The **pipeline** is an ordered transformation from loaded source data to the
frame that MolVis renders. It makes data operations visible, reorderable, and
undoable instead of hiding them in one-off UI actions.

## Read a pipeline from top to bottom

Consider this sequence:

```text
DataSource → Slice → ExpressionSelect → ColorByProperty → rendered frame
```

Each modifier receives the previous modifier's output. Slice changes which
atoms are visible. An expression after Slice can still select hidden atoms.

## Slice along a crystal plane

Add **Modification → Slice**. By default the normal is Cartesian. To cut
parallel to (110), turn on **Use Miller indices** and enter **h = 1, k = 1,
l = 0**. The plane follows the reciprocal lattice as the cell changes from
frame to frame. Slice shows a warning and skips frames without a cell in this
mode.

**Offset** is the signed distance from the Cartesian origin in Å. The
positive side stays visible. **Slab mode** keeps atoms within half the
**Slab thickness** on either side, including the faces. Use **Invert
selection** to show the other atoms. To switch from (100) to (010), set k
to 1 before setting h to 0, since (000) has no direction.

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

Where available, **Compute → Result → Download JSON** saves the complete
result to `compute.json`, including values beyond the chart preview. For
per-frame results the file contains every returned `{frameIndex, value}`
entry, even when the slider shows one frame. Typed arrays become JSON arrays.
The file keeps nested data, original field names and any `shape` and `shapes`
fields. Big integers (including uint64 IDs) use exact decimal strings.
Negative zero and non-finite numbers use the strings `"-0"`, `"NaN"`,
`"Infinity"` and `"-Infinity"`.

**Mean squared displacement (MSD)** needs unwrapped positions. For a periodic
trajectory, Compute checks suspected jumps between sampled frames against
the cell’s minimum-image displacement. Motion along a nonperiodic axis
counts in full. The **Unwrap trajectories** modifier can restore
continuous coordinates in the pipeline. Compute reads the source trajectory,
so load unwrapped coordinates for MSD. If the sampling interval is large,
try a smaller stride. Without a cell, MSD uses the supplied positions and
cannot check for wrapping.

In **Color by property**, choose a numeric column and select a **Color map**.
**Reverse color map** swaps the endpoint colors while keeping the range fixed.
The legend follows both settings. String and categorical properties use the
categorical theme instead.

**Coordinates:** Simulation cell → Wrap sets a post-compose policy (as
deposited / wrap atoms / wrap molecules / unwrap trajectory). Draws consume the
post-policy frame. CHGCAR/CUBE grids are not rewritten by this policy.

To follow motion across a periodic boundary at one point of the pipeline, add
**Unwrap trajectories** after any manual cell, coordinate edits or filters
that should apply to the entire path. MolVis adds the
shortest periodic displacement between each pair of consecutive frames, even
when you jump ahead. A backward seek can take longer because it replays from
frame zero. Use closely spaced snapshots so the nearest image represents the
actual motion. **Keep bonded atoms together** joins molecules split across
the boundary by default. Turn it off to track each atom independently.

In **Volume cloud**, turn on **Periodic images** to repeat the grid once in
each direction along every periodic lattice vector. Including the original
cell, a wire shows 3 images, a slab 9 and a fully periodic grid 27. With the
switch off or no periodic axes, only the original cell appears. Isosurfaces
wrap only on fully periodic grids.

The cloud threshold is a fraction of the largest finite voxel magnitude.
MolVis skips non-finite voxels and warns if no finite nonzero value remains.

**Iron law:** only steps that change the canvas belong in the pipeline. Charts
and pure numerical analyses (RDF, MSD, spectra, Rings, …) live in the **left
Compute** panel, driven by the molrs compute catalog plus product entries.
Compute updates availability when the current frame gains or loses a simulation
cell. For example, Radical Voronoi is available only on frames with a cell.

For catalog analyses, omitting a parameter uses its default. A blank numeric
field is an error. Compute accepts numeric strings such as `"6"`, checks
inclusive limits and lists the allowed choices for an invalid selection.
Integer fields and integer lists require whole numbers. Integer list entries
must be nonnegative, and required lists need at least one entry. For a bond
distribution, enter `min, max, bins` with `max` greater than `min` and a
positive integer bin count, for example `0, 10, 100`.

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
Drag to reorder. In any built-in Stage mode, focus the canvas or hover over it
and press Ctrl/Cmd+Z to undo the last command. Press Ctrl/Cmd+Shift+Z or
Ctrl/Cmd+Y to redo it. Text fields keep their own undo and redo shortcuts.

## Edit atom types

Select the atoms, add **Edit types**, and clear **Element** to change only
the type. For a LAMMPS frame with only `type_id`, enter a non-negative
64-bit integer such as `3`. A later **Select Type** step can then match
`3`. Names and out-of-range IDs produce an error that includes the value.

If a string `type` column exists, both steps use it even when `type_id`
is present. A label such as `003` keeps its leading zeros. If neither
column exists, **Edit types** creates string labels and leaves unselected
rows blank.

## Smooth trajectory

Choose **Pipeline Add → Modification → Smooth trajectory** to average each
atom's coordinates. The default **Window half-width** of 1 includes the
current pipeline input and one trajectory frame on either side. At the first
and last frames it averages just two frames. Set the half-width to 0 to pass
the current frame through unchanged.

MolVis matches atoms by `id` and keeps the current row order. If every frame
lacks IDs, rows must stay in the same order. If a frame is unreadable, lacks
coordinates, has a different atom count, or has inconsistent or duplicate
IDs, smoothing stops and reports the frame index.

**Vector field** draws arrows for all atoms unless you give it a selection
scope. Only selected atoms with finite positions and vector components count
toward the arrow limit. An empty selection or a frame missing any configured
column clears the arrows. The eye control hides them, and removing the step
removes its overlay.

## Reopening a project

A saved project keeps every pipeline step with its settings, its place and the
selection it is scoped to, so a step such as Assign color follows the same
selection after `hydrateProject`, even if its pipeline ID changes. A setting
that is missing or invalid keeps its default. If a modifier type is
unavailable, MolVis skips that step and says so.

## Compute a property

Add **Modification → Compute property** before **Color by property**.
For example, name the output `r` and enter `sqrt(x^2 + y^2 + z^2)` to color
atoms by their distance from the origin, or name it `oxygen` and enter
`element O` to give oxygen atoms 1 and all others 0.

A formula that does not parse, or names a column the frame lacks, fails
validation and writes no column. Non-finite values are written as they are,
with one console warning giving the count. The output cannot be named after a
coordinate column, `id` or `element`.

## Vector field sampling

**Vector field** draws arrows at atom positions using three vector columns
(by default `fx`, `fy`, `fz`). It skips rows with a non-finite position or
vector. Above the default limit of 5,000 arrows, it samples evenly in row
order from the first valid row to the last. Rebuilding the same field keeps
the same sample. Magnitude colors use the largest magnitude among all valid
rows, even if that arrow is outside the sample.

Set `maxArrows` to a non-negative integer in `VectorFieldModifier.updateConfig`
or `VectorFieldOverlay.create` / `update`. Zero hides all arrows and one picks
the middle valid row. The overlay reports `drawnCount` and `totalCount`
(all position/vector pairs before filtering). The modifier logs a warning
with both counts when they differ.

## Displacement vectors

Choose **Add → Analysis → Displacement vectors** and set
**Reference frame index** (zero-based, default 0). Each vector points from
the reference position to the current position in Å. MolVis uses the minimum
image along periodic cell directions, including in tilted cells.
Choose **Add Vector field (Displacement.\*)** to draw the arrows.

MolVis composes the reference from the same enabled sources as the current
frame and applies the steps above this one. Disabling a source excludes it
from both.
MolVis matches atoms by unique `id` and keeps the current row order. If both
frames lack IDs, their rows must be in the same order. If the reference
cannot be read, coordinates are missing, atom counts differ, or IDs cannot
be matched one-to-one, the step reports an error and produces no vectors.

## A prediction exercise

Imagine selecting `element O`, assigning those atoms red, then hiding the same
selection. The color modifier still runs, but its result is invisible because a
later modifier removes the target atoms. Moving Hide selection above Assign
color means the color modifier receives no selected oxygen atoms.

## Checkpoint

Given two modifiers, you should be able to ask which one receives the other's
output. Next, add time by learning how a [trajectory](trajectory.md) supplies a
different source frame at each index while reusing one pipeline definition.
