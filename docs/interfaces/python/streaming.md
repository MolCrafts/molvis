# Streaming a live simulation

`set_trajectory` replaces the whole trajectory: it resends every frame, rebuilds
the pipeline, and re-frames the camera. That is right for a file you just
loaded and wrong for a run that is still going — driving an MD loop through it
costs O(N²) bytes and rebuilds the scene on every step.

`append_frame` is the streaming ingress. It sends one frame, rebuilds nothing,
and moves the camera only on the frame that creates the scene.

## The producer is Python

The direct case: your integrator and the viewer are the same process.

```python
import molvis as mv

scene = mv.Stage()
scene.set_trajectory([system.frame])        # establish the scene once

for step in range(n_steps):
    integrator.step()
    scene.append_frame(system.frame)
```

`append_frame` does not wait for the browser to acknowledge, so a fast loop is
not throttled by a round trip per step. Pass `wait_for_response=True` when a
dropped frame would be a bug rather than a skipped redraw.

Pass `follow=False` to keep the playhead where the user parked it while frames
keep arriving:

```python
scene.append_frame(system.frame, follow=False)
```

For direct JSON-RPC calls, `scene.append_frame` takes a `params` object
with the encoded `frame` and an optional boolean `follow` (default `true`).
A value such as `"false"` or `null` returns `-32602` (Invalid params)
without appending the frame or moving the playhead.

## The producer writes a trajectory file

A run that writes a LAMMPS dump (`.lammpstrj`, `.dump`) is followed from the
shell, with no change to the run:

```bash
molvis stage run.lammpstrj --follow             # look every 2 s
molvis stage run.lammpstrj --follow --interval 10
```

Every whole frame the file holds is drawn at once, then each new one as the
run writes it, until the page closes or `Ctrl+C`; the file need not exist
yet. A frame still being written is never drawn: only whole lines are read,
and a last frame with fewer atom rows than its header states waits for the
next look. Each look reads only what follows the frames already drawn. A
rewritten file (a restarted run) — one that became shorter, was replaced,
or now starts differently — stops the follower with an error rather than
drawing frames that no longer describe it. Have the writer flush each frame (LAMMPS: `dump_modify ID flush
yes`) so frames appear as they are written. In Python the same follower is
`molvis.follow.TrajectoryFollower(path).poll()`, which yields each new whole
frame once, for `append_frame`. If you stop iterating early, call `poll()`
again on the same follower to get the remaining frames in order, even if
the file hasn't grown. `frames_read` counts only the frames yielded so far.

## The producer is somewhere else

When the simulation is a Rust binary, a job on a cluster, or anything that
should not also serve a web page, it publishes frames on its own socket with
[`molrs.stream.Publisher`][molrs-net] and MolVis relays them:

```text
producer ──► molrs Publisher ──ws://──► FrameStream ──► append_frame ──► browser
```

The producer side, in Python:

```python
import molpy as mp

with mp.stream.Publisher("127.0.0.1:8765") as server:
    for step in range(n_steps):
        integrator.step()
        server.send(system.frame)
```

`send` never blocks on the network. When a viewer cannot keep up, the oldest
buffered frame is dropped so the simulation is never throttled by rendering.

The same thing in Rust is `molrs::stream::Publisher::bind("127.0.0.1:8765")`
followed by `server.send(&frame)` — the wire format is molrs's, so either
language produces a stream MolVis can read.

The viewer side:

```python
import molvis as mv

scene = mv.Stage()

with mv.FrameStream(scene, "ws://localhost:8765") as stream:
    stream.wait_for_connection(timeout=30)
    input("streaming — press enter to stop")
```

`FrameStream` reads on its own threads, so a notebook cell or a script keeps
control. It re-dials by default: opening the viewer before the simulation
starts is the normal case, not an error.

`stop()` discards queued frames and lets an append already in progress finish.
If `stop()` raises `TimeoutError`, call it again to finish shutdown before
restarting. This keeps a late append from overwriting newer frames.
Call `start()` again on the same stream to receive fresh frames. The counters
are cumulative, so to wait for the next frame after a stop, save
`target = stream.frames_forwarded + 1` before restarting and then call
`stream.wait_for_frames(target)`.

### Keeping up

Two separate controls, for two separate problems:

| Setting          | Problem it solves                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `max_rate_hz=10` | The producer emits more detail than you want to watch. Deliberate downsampling.                                           |
| `queue_size=4`   | The viewer momentarily stalls. The oldest pending payload is dropped, so a slow renderer costs frames rather than memory. |

```python
mv.FrameStream(scene, url, max_rate_hz=10, queue_size=8)
```

### Talking back

A viewer can ask the producer to change what it is doing. The producer decides
what a command means — nothing in the transport acts on one.

```python
import molpy as mp

stream.send_command(mp.stream.ControlCommand.pause())
stream.send_command(mp.stream.ControlCommand.set_frame_rate(30.0))
stream.send_command(mp.stream.ControlCommand.set_subset([0, 1, 2]))
```

On the producer side:

```python
cmd = server.recv_command(timeout=0.0)      # 0.0 polls, returns immediately
if cmd is not None and cmd.kind == "pause":
    paused = True
```

### When nothing arrives

A stream that reconnects can otherwise stay silent forever. `last_error` says
why:

```python
stream.wait_for_frames(1, timeout=10)       # raises TimeoutError with the reason
print(stream.frames_received, stream.frames_forwarded, stream.frames_dropped)
print(stream.last_error)
```

For a producer that runs once, pass `reconnect=False`. If the connection
fails or closes, the worker finishes the queued frames. After that,
`wait_for_frames(count)` returns the total if it reached `count`, and raises
`mv.StreamError` otherwise. `wait_for_connection()` also raises
`mv.StreamError` once the stream ends. Both errors include the received,
forwarded and dropped counts and `last_error`, even with `timeout=None`.
With the default `reconnect=True`, waits continue across reconnects.

## What a streamed frame is not

Two things behave differently from a loaded trajectory, both deliberately:

- **Streamed frames are not kept for reconnect.** A browser that reloads
  mid-stream shows whatever `set_trajectory` last established until the next
  frame arrives. Retaining the run would hold every frame in Python memory and
  re-serialize all of it on each reload.
- **A streamed `Frame` must not be retained.** It is valid for the duration of
  the call and no longer — it belongs to the relay's worker thread. Copy what
  you need inside the call (`np.array(frame["atoms"]["x"])`) rather than
  keeping the frame.

[molrs-net]: https://github.com/MolCrafts/molpy
