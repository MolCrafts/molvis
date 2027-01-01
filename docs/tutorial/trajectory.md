# Trajectories and frames

A **trajectory** is an indexed sequence of frames. A structure answers “where
are the atoms now?”; a trajectory answers that question repeatedly over time.
Most trajectories share topology while coordinates and box dimensions vary.

## A three-frame example

The viewer below receives three concatenated XYZ frames. Use the trajectory
control or the arrow keys to change the active index.

```molvis {format="xyz" controls="view trajectory"}
3
name=water_0 Connct="[0,1,0,2]"
O  0.0000  0.0000  0.0000
H  0.9572  0.0000  0.0000
H -0.2390  0.9266  0.0000
3
name=water_1 Connct="[0,1,0,2]"
O  0.0000  0.0000  0.0800
H  0.9300  0.0900 -0.0200
H -0.1800  0.9000  0.0800
3
name=water_2 Connct="[0,1,0,2]"
O  0.0000  0.0000 -0.0600
H  0.9000 -0.1000  0.0600
H -0.3000  0.8800 -0.0200
```

## What changes when you seek

Seeking changes the active frame index, updates frame-dependent coordinates and
properties, reruns the pipeline, and refreshes visible geometry. It does not
replace the global representation, camera settings, or pipeline definition.

This separation matters when comparing time steps: if frame 10 is spacefill and
frame 11 silently becomes wireframe, visual comparison is misleading. MolVis
therefore treats representation as scene state shared across the trajectory.

## Streaming and large trajectories

Small multi-frame text files can be parsed eagerly. Binary DCD/TRR/XTC and Zarr
sources may expose random-access readers so MolVis loads or decodes the requested
frame without retaining every expanded frame in memory. The timeline contract
stays the same: a frame count, a current index, and a way to seek.

`Trajectory.fromProvider` and `Trajectory.fromAsyncProvider` can open an index
with more than 2³² frames. MolVis stores only explicit box overrides. Otherwise,
`currentBox` reads the active frame's cell. With an async provider, use
`await trajectory.frame(index)` to load the frame, then `trajectory.seek(index)`
to make it active. Replacing a frame without a box override makes
`currentBox` read the replacement's cell.

### Opening an mrec record

Open the whole `.mrec` directory or a `.mrec.zip` archive with stored entries.
A record with only a `frame` snapshot opens at one frame. When it also has a
`trajectory`, the viewer shows the snapshot alongside every step and uses the
sequence length for playback. If there are no steps and no snapshot, check
that the export included a `frame` or a nonempty `trajectory` section. Metadata
or a `system` section alone cannot supply a frame.

When using the Stage readers directly, call the returned `dispose()` once the
scene has stopped using the frames. Repeated calls are safe. Open the record
again to resume reading after disposal.

You can open gzip files such as `protein.pdb.gz`, `water.xyz.gz`,
`run.dump.gz`, and `run.dcd.gz` directly in the browser app. Keep the
original extension before `.gz` so MolVis can choose the reader. MolVis
decompresses the whole file before opening it. For trajectories of 512 MiB
or more after expansion, unpack the file first so MolVis can stream it.

## Draw atom paths

Once indexing finishes, add **Generate trajectory lines** under **Visualization**.
Choose a selection and set **Max atoms** to limit the number of paths. Without
a selection, the step traces the first atoms up to that limit. For concatenated
files, MolVis pairs each atom ID with its `source_id`. If those identities are
unique, reordering rows keeps the same paths even at the limit. If a chosen
identity occurs more than once within a source, the step follows row positions.
If only the topology supplies `source_id`, MolVis matches unique atom IDs to
that topology on each frame. For coordinate files without IDs, MolVis uses
the paired topology's ID alignment when available and otherwise follows row
positions.

**Frame stride** controls which frames MolVis reads, including on streamed files.
For example, stride 2 over six frames samples indices 0, 2, 4 and 5. The final
frame is always included. Seeking reuses the paths while the trajectory, atoms
and stride stay the same. If a sampled frame cannot be read or lacks a tracked
atom or its coordinates, MolVis reports its index and clears the paths. Removing
the step also clears the paths.

## Playback is repeated seeking

Playback advances indices on a clock. `Space` toggles playback; Left and Right
step one frame. Rendering can skip work when only coordinates changed, while a
topology change requires a fuller scene rebuild.

In the web app, playback waits for each frame to load. If a frame cannot be
read, playback pauses, the timeline returns to the active frame, and the viewer
shows which frame failed and why. You can retry or choose another frame. When
you drag the slider faster than frames load, the latest position wins.

## Save playback as a video

In the web app, open **Fullscreen** and use the **Camera Trajectory** panel.
Set the export frames per second, then choose **First**, **Last**, and **Step**
under **Trajectory frames**. Use the frame numbers shown on the timeline.
For the water example, set First to 1, Last to 3, and Step to 2 to record
frames 1 and 3.
Choose **Export trajectory** to download `molvis-trajectory.webm`.

The browser must support WebM canvas recording. The panel offers trajectory
export once at least two frames are indexed. Recording runs in real time, so
slow frame loads can extend the video. Keep the tab visible. **Cancel recording**
or leaving fullscreen discards the recording. MolVis returns to the frame you
were viewing when recording started.

## Checkpoint

Be able to name which state is per-frame (coordinates/properties) and which is
global (representation/pipeline configuration). The final tutorial page explains
how that combined state affects [export](export.md).
