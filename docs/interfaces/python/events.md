# Events and cached state

The browser sends interaction notifications back to Python. `Molvis` updates a
local state cache before invoking callbacks, so reading `scene.selection` does
not require a second RPC roundtrip.

## Subscribe

```python
def report_selection(event):
    print("atoms:", event["atom_ids"])
    print("bonds:", event["bond_ids"])

handle = scene.on("selection_changed", report_selection)
```

Remove the callback explicitly when its owner is disposed:

```python
handle.remove()
```

Callbacks run on the transport's asyncio thread. Do not update non-thread-safe
notebook or GUI state directly from a long callback; hand work off to the host
event loop.

## Choose which events arrive

| Event                                      | Sent              | Carries                                                                                                             |
| ------------------------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `hello_state`                              | on connect        | selection, mode, frame index and count                                                                              |
| `selection_changed`                        | by default        | `atom_ids`, `bond_ids`                                                                                              |
| `mode_changed`                             | by default        | `mode`                                                                                                              |
| `frame_changed`                            | by default        | `index`, `total`                                                                                                    |
| `status_message`                           | by default        | `text`, `type`                                                                                                      |
| `pipeline_changed`                         | by default        | `change` (`added`, `removed`, `reordered`, `scope`, `owner`, `cleared`, `restored`) and the entry or the whole list |
| `data_source_added`, `data_source_removed` | by default        | `entry`, `index`                                                                                                    |
| `object_added`, `object_removed`           | by default        | `id` (and `name` when added)                                                                                        |
| `history_changed`                          | by default        | `can_undo`, `can_redo`                                                                                              |
| `camera_changed`                           | after `subscribe` | `alpha`, `beta`, `radius`, `target`, `position`, `up`                                                               |

```python
scene.subscribe("camera_changed")          # many per second while it moves
scene.unsubscribe("pipeline_*", "status_message")
```

Both accept event names or prefixes ending in `*`, refuse a name that matches
no event, and return every event the session now receives.
`scene.send_cmd("events.list", {}, wait_for_response=True)` lists them all.

## Wait for one interaction

```python
event = scene.wait_for(
    "selection_changed",
    timeout=30,
    predicate=lambda value: len(value["atom_ids"]) >= 2,
)
```

`wait_for` suits linear teaching and analysis workflows: prompt the user, wait
for a specific state, then continue computation.

## Read cached state

```python
scene.selection
scene.current_mode
scene.current_frame
scene.n_frames
scene.can_undo, scene.can_redo
```

Call `scene.refresh_state()` only when you require an explicit frontend
roundtrip. Normal event flow keeps the cache current.

## Handle command errors

Synchronous query commands raise `MolvisRPCError` when the frontend returns a
JSON-RPC error:

```python
try:
    current = scene.export_frame()
except mv.MolvisRPCError as error:
    print(error.code, error)
```

Continue with [Video encoding](video.md).
