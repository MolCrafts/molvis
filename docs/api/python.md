# Python API Reference

The `molvis` Python package drives the same page bundle that powers the
standalone web app. A single `mv.Stage()` class works from both plain
scripts and Jupyter notebooks — in the former it opens a browser tab,
in the latter it mounts the same page bundle inline in the cell output
(via a Shadow DOM root for style isolation, no iframe). In both cases
communication is JSON-RPC 2.0 over a local WebSocket with token auth.

## Install

```bash
pip install molcrafts-molvis
```

```python
import molvis as mv
```

Requires Python 3.12+. The page bundle ships inside the wheel; no
separate frontend installation is needed.

## `run_demo`

`await mv.run_demo(source, globals(), delay=0.2)` runs Python source one
top-level statement at a time. Pass the cell body without the
[`%%mv.demo` line](../interfaces/python/notebooks.md#step-through-a-demo).
Both forms accept a finite, non-negative delay in seconds (default `0.2`).
Use zero to keep loop interrupt checks without waiting between steps.
An invalid delay raises `ValueError` and the notebook message quotes the
magic line.

## `Molvis`

### Constructor

```python
mv.Stage(
    name: str = "default",
    *,
    transport: Transport | None = None,
    width: int = 1200,
    height: int = 800,
)
```

- **`name`** — registry key for `Molvis.get_scene(name)`. Duplicate
  names return the cached instance (no second transport started).
- **`transport`** — override the default `WebSocketTransport`. Pass a
  custom transport to host the page on a CDN, pin a port, or plug in a
  fake for tests.
- **`width`, `height`** — cell mount size in CSS pixels (Jupyter host
  only; standalone uses the browser viewport).
- **`extensions`** — run the installed `molvis.extensions` entry points
  (default `True`); `stage.extensions` lists the ones that ran. See
  [Packaging a modifier as an extension](../interfaces/python/modifiers.md#packaging-a-modifier-as-an-extension).

### Drawing

```python
scene.draw_frame(frame)                 # render a single frame
scene.draw_box(box)                     # add a simulation box
scene.set_style(style="spacefill")      # complete look
scene.set_style(style="skeletal", outline=True)
scene.set_material("atom", "glossy", specular=0.2)
scene.set_material("bond", "matte")
scene.set_representation("spacefill")    # keeps materials and scene effects
scene.snapshot()                         # → PNG bytes
```

`style` accepts `ball-and-stick`, `flat`, `ball-and-tube`, `tube`,
`metal-tube`, `wireframe`, `bubble`, `spacefill`, `skeletal`, or `graph`.
`set_style` picks geometry, shading, outline and bond color together and keeps
the current highlight coefficients. Use
`set_representation` for geometry alone and `set_material` for one surface.
`scene.REPRESENTATION` lists geometry IDs (without `flat`), and `scene.MATERIAL`
lists `matte`, `glossy`, `illustrative`, `unlit`. A complete custom material uses
`shading="lit"`, `specular=...`, `specular_power=...`. Material errors are
returned through the existing synchronous RPC response path.

Drawing another frame preserves these choices. See
[Molecular representations](../tutorial/representations.md).

`frame` is a `molpy.Frame`. Dense numeric arrays are shipped as binary
buffers, so million-atom frames don't balloon the JSON message.

### Render figure panels

`molvis render spec.json` calls `molvis.render.load_spec(Path("spec.json"))`
before starting the browser. Each panel needs a `structure` file and a distinct
`.png` `output`. Relative paths start at the spec's directory. Unknown `style`
or material `preset` names at either level, missing files and duplicate outputs
raise `RenderSpecError` with the field path, such as `panels[1].materials.atom.preset`.
If a structure reader fails, the error identifies the panel and no PNGs are written.

For example, the second panel keeps the glossy atom preset and changes only
its specular strength. A panel can also replace a target's material by specifying
a preset or all three custom fields (`shading`, `specular`, `specularPower`).

```json
{
  "materials": { "atom": { "preset": "glossy" } },
  "panels": [
    { "structure": "water.xyz", "output": "a.png" },
    {
      "structure": "water.xyz",
      "output": "b.png",
      "materials": { "atom": { "specular": 0.1 } }
    }
  ]
}
```

`scene.draw_bond(i, j)` uses zero-based indices in drawing order. After
`scene.draw_frame(frame, wait=True)` places the first `n` atoms, the next
`scene.draw_atom(...)` has index `n`. Negative or out-of-range indices raise
`IndexError`.

By default, `draw_frame` returns without waiting for atom IDs. If any frame
was drawn this way, `draw_bond` raises `RuntimeError` before sending a bond.
Use `scene.clear()` or `scene.new_frame()` to reset the indices, then redraw
each frame with `wait=True`. `scene.new_frame(clear=False)` keeps the current
indices and leaves the error in place if a frame was drawn without waiting.

### Trajectories & streaming

```python
scene.set_trajectory(frames)             # replace the trajectory (rebuilds)
scene.append_frame(frame)                # append one frame (no rebuild)
scene.append_frame(frame, follow=False)  # …and leave the playhead alone
```

`set_trajectory` is for data you already have; `append_frame` is for a run
still in progress. To relay a stream published by another process with
`molrs.stream.Publisher`:

```python
with mv.FrameStream(scene, "ws://localhost:8765") as stream:
    stream.wait_for_connection(timeout=30)
```

See [Streaming a live simulation](../interfaces/python/streaming.md).

### Events & cached state

Canvas interactions flow back to Python as JSON-RPC notifications.
Registered callbacks fire immediately; cached state properties stay
current without polling.

```python
handle = scene.on("selection_changed",
                  lambda ev: print(ev["atom_ids"]))
handle.remove()

ev = scene.wait_for("selection_changed", timeout=30)

scene.selection         # Selection(atom_ids=(...), bond_ids=(...))
scene.current_mode      # "view" | "select" | "edit" | "measure" | "manipulate"
scene.current_frame     # int
scene.can_undo          # bool, from history_changed

scene.subscribe("camera_changed")   # opt-in events; see events.list
```

Callbacks run on the transport's asyncio thread; `wait_for` is
main-thread-safe and is preferred for synchronous workflows.

### Python modifiers

```python
@scene.python_modifier(name="Height", timeout=10.0)
def height(frame, frame_index):        # molpy Frame in, Frame out
    frame["atoms"]["height"] = frame["atoms"]["z"]
    return frame

scene.add_python_modifier(fn, name="Height")   # -> modifier id
```

The canvas sends each frame the step sees as `modifier.apply` and continues
with the returned frame; see [Python functions as pipeline
steps](../interfaces/python/modifiers.md).

### Registry

```python
mv.Stage.list_scenes()          # -> ['default', 'protein', ...]
mv.Stage.get_scene("protein")   # -> existing Molvis
scene.close()                     # stop transport + drop from registry
```

### Error handling

Fire-and-forget commands log errors asynchronously. Query commands
surface frontend exceptions as `mv.MolvisRPCError`:

```python
from molvis import MolvisRPCError

try:
    scene.export_frame()
except MolvisRPCError as exc:
    print(exc.code, exc)
```

## `WebSocketTransport`

The sole transport implementation. By default, serves the bundled
`dist/` on an OS-assigned port, generates a random token, and
opens the browser (outside Jupyter).

```python
mv.WebSocketTransport(
    page_base_url=None,    # external base URL where the page is hosted
    host="localhost",
    port=0,                # 0 = pick a free port
    token=None,            # auto-generated if None
    open_browser=True,
)
```

- `page_base_url=None` → the transport serves `dist/` itself on
  the same port as the WebSocket.
- `page_base_url="https://cdn.example/app"` → the transport serves
  only the WebSocket endpoint; the page bundle is fetched from the
  CDN. The Jupyter cell loader resolves all `<script>` and `<link>`
  asset URLs relative to this base.

The handshake is:

    client → server   {"type":"hello", "token":"…", "session":"…"}
    server → client   {"type":"ready"}                   (✓)
                      ws.close(1008, "auth")              (✗ token mismatch)

After `ready`, JSON-RPC 2.0 flows in both directions (requests with
`id`, notifications without).

## Worked example

```python
import molpy as mp
import molvis as mv

frame = mp.Frame(
    elements=["O", "H", "H"],
    positions=[(0, 0, 0), (0.9572, 0, 0), (-0.2399, 0.9266, 0)],
)

scene = mv.Stage(name="water", width=600, height=400)
scene.draw_frame(frame)
scene.set_view_mode("select")
scene
```

Click on the oxygen atom in the canvas, then:

```python
print(scene.selection.atom_ids)
# -> (0,)
```
