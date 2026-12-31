# Render benchmarks

The render benchmark loads a synthetic lattice of 10⁵, 10⁶ and 10⁷ atoms
into the standalone viewer bundle and measures, per size:

| Measure     | What it times                                                         |
| ----------- | --------------------------------------------------------------------- |
| Load        | `scene.set_trajectory` from the call until the scene is built         |
| First frame | the same call until the first frame painted after it                  |
| Rotation    | frames per second while the camera orbits for a few seconds           |
| Playback    | trajectory frames shown per second while stepping through the frames  |
| Memory      | the page's whole memory after loading: JS heap, WASM heap and workers |

The structure goes through the public command API, the path the Python
controller uses, so the numbers include decoding, the pipeline and the
compute worker that builds large instance buffers.

## Running it

```bash
npm run build:stage-viewer
npm run bench                                   # SwiftShader, as on CI
MOLVIS_BENCH_GPU=1 npm run bench                # this machine's GPU
MOLVIS_BENCH_SIZES=1000000 npm run bench        # one size
```

`MOLVIS_BENCH_WINDOW_MS` sets how long rotation and playback are each
sampled (default 3000). Results go to `stage-viewer/bench/results/`:
`latest.json` for this run and `history.json` for the trend, which each run
appends to and compares against. `MOLVIS_BENCH_HISTORY` points the history
elsewhere.

## In CI

The nightly workflow runs all three sizes on a hosted runner. Hosted runners
have no GPU, so Chromium renders with SwiftShader and the frame rates are a
regression signal, not a target. The history travels between runs in the
Actions cache; each run writes the latest table, with the change from the
previous run, to the job summary and uploads the results.

## Reference hardware

The targets are 10⁶ atoms rotating at 30 fps or more and playing back at
15 fps or more, and 10⁷ atoms loading and staying interactive. Measured on
Apple M4 (24 GB) in Chromium with ANGLE on Metal, `MOLVIS_BENCH_GPU=1`,
1280 × 720 canvas, ball-and-stick:

|      Atoms | Load (ms) | First frame (ms) | Rotation (fps) | Playback (fps) | Memory (MB) |
| ---------: | --------: | ---------------: | -------------: | -------------: | ----------: |
|    100 000 |       107 |              108 |           60.0 |           60.0 |         112 |
|  1 000 000 |       463 |              464 |           60.0 |           21.9 |         241 |
| 10 000 000 |     5 512 |            5 517 |           27.7 |            1.0 |       1 214 |

Rotation stops at the display's 60 Hz. The benchmark frames the whole
lattice, where every spatial chunk is in view; zoomed in on a corner of the
10⁷-atom lattice, culling and the distant LOD take a fixed view from about
12 to about 20 fps. Runs on one machine vary by about 10 %. Re-measure after changes to
loading, the pipeline or the impostor buffers, and update this table.
