# Frames, trajectories, and styles in Python

Python sends molecular data as `molpy.Frame` objects. Numeric arrays travel as
binary buffers instead of expanding into large JSON lists. The RPC wire preserves
native integer widths, float64, booleans, strings, and each column's dimensions.
Column dimensions are independent of a block's structural grid shape. A column's
declared dtype is kept as-is; identity columns must already be `u64`.
Block, column and metadata names pass through the JSON envelope unchanged,
including `__proto__` and `constructor`. The wire carries 64-bit integer
metadata as tagged decimal strings to preserve every digit.

Complex values, null rows, empty boolean columns, and declared column precision or reference targets
raise `WireError` because the browser's column setter cannot reconstruct them.
Python also reports `WireError` for multidimensional strings, which its native
binding cannot currently insert. Numeric conversions must preserve every value;
integer overflow and precision loss are rejected.

## Draw atoms and bonds

```python
scene.new_frame()
scene.draw_atom(x=0, y=0, z=0, element="O")
scene.draw_atom(x=1.21, y=0, z=0, element="O")
scene.draw_bond(0, 1, order=2)
scene.commit()
```

`new_frame()` clears the scene by default. Pass `clear=False` to leave it
unchanged. Python bond endpoints are zero-based indices into the atoms drawn
in this session. Use `commit()` to save the edits to the current frame.

For direct JSON-RPC calls, supply named `params` as an object. Omitting
`params` means `{}`. The router rejects malformed inputs with
`-32602` (Invalid params) before changing the scene or undo history.

- `scene.new_frame` accepts a boolean `clear` (default `true`).
- `scene.draw_atom` requires finite `x`, `y`, and `z` numbers and a nonblank
  `element` string.
- `scene.draw_bond` takes existing scene atom IDs in `atomi` and `atomj`,
  as returned by `scene.draw_atom` or `scene.draw_frame`. Each ID must be
  an integer from 0 through 9007199254740991. The numeric bond `order`
  can be 1, 2, or 3 and defaults to 1.

## Draw one frame

```python
scene.draw_frame(frame)
```

`draw_frame` places the frame's atoms and bonds in the edit working tree at
their own coordinates, as an Edit-mode stamp does, and one undo removes them.
It adds to what is already drawn: a second call places a second structure
beside the first. The working tree is not a pipeline source, so modifiers act
on it only after `commit()` writes it into the scene. To show a structure
through the pipeline, or to replace what is shown, send it with
`set_trajectory([frame])`. Neither call resets representation or theme.

Objects with a `to_frame()` method can use:

```python
scene.draw_atomistic(molecule)
```

## Send a trajectory

```python
scene.set_trajectory(frames)
```

`frames` must contain at least one `molpy.Frame`. Each frame carries its own
box on `frame.box`; there is no parallel `boxes=` list, because one that was
shorter than `frames` silently left the later frames unboxed.

`set_trajectory` **replaces** the trajectory and rebuilds the scene. To add
frames to a run that is still going, see
[Streaming a live simulation](streaming.md).

When the browser reconnects, it restores the saved trajectory with the same
rules as the initial load. It reads unwrapped `xu/yu/zu` coordinates as
`x/y/z`, fills missing atomic numbers from explicit element symbols, and
treats a zero-size box as absent. It does not guess missing elements.

A frame's metadata travels with it: numbers, strings and JSON documents
(lists and objects) reach the page as `frame.meta` holds them. Booleans and
fixed-length vectors stay behind (a list of three booleans too: the page
would take it for one), and a value the wire cannot carry, such as NaN, is
left out with a warning. A crystal
that states P1 — `meta["symops"] == ["x,y,z"]`, as `molpy.io.read_cif`
leaves a crystal file and `molpy.builder.Lattice.crystal` builds one — is a
crystal cell to the page, and its **Boundary** step attaches by itself.

## Set global visual state

```python
scene.set_style(style="skeletal", outline=True)
scene.set_background("#ffffff")
scene.set_theme("tab10")
```

Available styles are `ball-and-stick`, `flat`, `ball-and-tube`, `tube`,
`metal-tube`, `wireframe`, `bubble`, `spacefill`, `skeletal`, and `graph`.
Outline is configurable only for `flat`, `skeletal`, and `graph`.

Element colours come from a palette (`mv.Stage.ELEMENT_PALETTE`: `ovito`,
the default, `cpk`, `vivid`, `vesta`), with per-element overrides on top of
it; coordination polyhedra take their centre atom's colour. The camera
projection is `perspective` or `orthographic`:

```python
scene.set_element_palette("vesta")
scene.set_element_colors({"Zr": "#3d97bd", "La": "#e6b85c"})  # None removes one
scene.camera.set_projection("orthographic")
```

### Reload the Stage page

When the page reconnects to the same Python session, Stage sends the last
confirmed trajectory and pipeline, then restores the script's style,
representation, atom and bond materials, theme, element palette and overrides,
background, atom colours, frame labels and modifier parameters. A rejected
change leaves the previous value in place. If a restore command fails, Python
logs the failure and continues with the remaining settings.

`scene.clear_pipeline()` keeps the trajectory and its frame labels for reload.
`scene.clear()` and a replacement trajectory discard the old atom colours and
labels while keeping global appearance settings. Frames added by
[`append_frame`](streaming.md) stay outside the reconnect snapshot.

### An ionic crystal as VESTA draws it

Bonds searched per element pair (VESTA's "Search A2 bonded to A1"), with the
coordination polyhedra of the pairs that ask for them; a crystal cell's
Boundary step brings in the ligands across the cell faces, so no polyhedron
is cut (VESTA's boundary mode 2). Add `Create bonds` after Boundary:

```python
scene.set_trajectory([mp.io.read_cif(Path("llzo.cif"))])  # states P1: Boundary attaches
scene.add_modifier("Create bonds")       # also adds "Coordination polyhedra"
scene.get_modifier("Create bonds").set_params(criterion="pairs", pairs=[
    {"a1": "Zr", "a2": "O", "min": 0.0, "max": 2.4, "polyhedra": True},
    {"a1": "La", "a2": "O", "min": 0.0, "max": 2.8, "polyhedra": True},
    {"a1": "Li", "a2": "O", "min": 0.0, "max": 2.4, "polyhedra": False},
])
scene.get_modifier("Coordination polyhedra").set_params(
    opacity=0.9, showEdges=True, edgeWidth=0.03, edgeColor="#333333")
```

## Export molecular data

```python
current = scene.export_frame()
```

The returned frame reflects the current staged/pipeline scene content.
On export, Stage omits nonfinite numbers (NaN and either infinity), booleans
and fixed-length vectors from frame metadata. The viewer console warns for
each omission and names the operation and key, such as
`scene.export_frame` and `meta.energy`. Boolean columns still travel with
the frame. Use `snapshot()` for PNG image bytes.

Continue with [Events and state](events.md).
