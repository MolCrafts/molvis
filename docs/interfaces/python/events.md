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

With the WebSocket transport, commands such as `mark_atom`, `append_frame`
and `set_frame_labels` return without waiting for a reply by default. If the
page rejects one, the `molvis` logger emits a warning and the scene dispatches
one `command_failed` event. Subscribe before sending the command.

```python
def report_failure(event):
    print(event["method"], event["code"], event["message"])

handle = scene.on("command_failed", report_failure)
scene.mark_atom(42)
```

The event dictionary contains the full RPC `method` (for example,
`"overlay.mark_atom"` or `"scene.apply_state"`), the integer JSON-RPC error
`code` and the frontend's `message` string. Successful replies are silent.
Callbacks run on the transport thread, so schedule any follow-up commands
on another thread.

The transport tracks up to 4,096 unanswered background commands and timed-out
requests per connection, dropping the oldest first. It clears these records
on disconnect. A late reply after a timeout and an unknown request ID produce
distinct debug logs. Neither triggers `command_failed`.

Queries and commands sent with `wait_for_response=True` raise `MolvisRPCError`
on a frontend error without dispatching `command_failed`. Use this option when
the next step depends on success.

```python
try:
    current = scene.export_frame()
except mv.MolvisRPCError as error:
    print(error.code, error)
```

Continue with [Video encoding](video.md).
