# Python functions as pipeline steps

A Python function can compute one step of the canvas pipeline. The step sits
in the pipeline list like any modifier; for every frame it sees, the canvas
sends the frame to the function and continues with the frame it returns.

```python
import numpy as np
import molvis as mv

stage = mv.Molvis()
stage.set_trajectory(frames)   # a list of molpy Frames

@stage.python_modifier(name="Height above the slab")
def height(frame, frame_index):
    atoms = frame["atoms"]
    z = np.asarray(atoms["z"])
    atoms["height"] = z - z.min()
    return frame

stage.add_modifier("Color by Property")   # then pick the `height` column
```

The function receives a molpy `Frame` and its trajectory index (`None` off a
trajectory) and returns a `Frame` — usually the same one with a new per-atom
column, which a later step colours or selects by. It reruns as the playhead
moves, so the column follows the trajectory.

- **Frames travel binary.** The step uses the same Frame wire as
  `draw_frame`, in both directions.
- **Replies are cached.** The canvas keeps the last 64 replies per step,
  keyed by frame and input, so scrubbing back costs no round trip.
- **Failures are visible.** A function that raises, returns something other
  than a `Frame`, or takes longer than `timeout` seconds (default 10) fails
  the step with its message; nothing is silently passed through.
- **Calls run one at a time** on a worker thread of the transport, never on
  the socket thread.

`stage.add_python_modifier(fn, name=..., timeout=...)` is the call form; it
returns the step's id. Remove the step with `stage.remove_modifier(id)` (the
decorator leaves it on the function as `height.modifier_id`). Adding and
removing are undoable like any pipeline edit.

The step needs its Python session: while it is disconnected the step fails,
naming itself. It needs the WebSocket transport, which answers the canvas's
requests; the in-process Pyodide transport does not.

## Packaging a modifier as an extension

An installed package can set up every new stage. Declare a setup function in
the `molvis.extensions` entry-point group:

```toml
# pyproject.toml of the molvis-height package
[project.entry-points."molvis.extensions"]
height = "molvis_height:setup"
```

```python
# molvis_height/__init__.py
import numpy as np

def setup(stage):
    @stage.python_modifier(name="Height above the slab")
    def height(frame, frame_index):
        z = np.asarray(frame["atoms"]["z"])
        frame["atoms"]["height"] = z - z.min()
        return frame
```

After `pip install molvis-height`, every `mv.Molvis()` calls `setup(stage)`
once, at the end of its construction, in entry-point name order;
`stage.extensions` lists those that ran. `setup` may do anything a script
does with the stage: add Python modifiers, subscribe to events, send commands.

An extension that fails to load, names something that is not callable, or
raises stops the stage's construction with `molvis.extensions.ExtensionError`
naming the extension. `mv.Molvis(extensions=False)` starts a stage without
any; `molvis.extensions.discover()` lists what is installed.

