import type { BenchResult } from "./history";

/** What one size measures; `frames` ≥ 2 to measure playback. */
export interface MeasureArgs {
  readonly atoms: number;
  readonly frames: number;
  /** How long rotation and playback are each sampled. */
  readonly windowMs: number;
}

/**
 * Runs inside the fixture page (Playwright serializes it, so it closes over
 * nothing): builds a lattice trajectory, loads it through the public
 * `scene.set_trajectory` command, then samples the canvas.
 */
export async function measureInPage(
  args: MeasureArgs,
): Promise<{ result: BenchResult; renderer: string }> {
  // The viewer's public `app` — a MolvisApp — typed only as far as used here.
  interface Observable {
    add(callback: () => void): unknown;
    addOnce(callback: () => void): void;
    remove(observer: unknown): void;
  }
  interface App {
    world: {
      scene: {
        onAfterRenderObservable: Observable;
        getEngine(): { getGlInfo(): { renderer: string } };
      };
      camera: { alpha: number };
    };
    commands: {
      execute(name: string, app: App, params: unknown): Promise<unknown>;
    };
    events: {
      on(event: string, callback: () => void): void;
      off(event: string, callback: () => void): void;
    };
    seekFrame(index: number): Promise<void>;
  }

  const viewer = document.getElementById("viewer") as HTMLElement & {
    app: App | null;
  };
  const app = viewer.app;
  if (!app) throw new Error("The viewer has no app; did it fail to load?");
  const scene = app.world.scene;
  const nextPaint = () =>
    new Promise<number>((resolve) =>
      scene.onAfterRenderObservable.addOnce(() => resolve(performance.now())),
    );

  const { atoms, frames, windowMs } = args;
  const side = Math.ceil(Math.cbrt(atoms));
  const species = [6n, 7n, 8n, 1n];
  const numbers = new BigUint64Array(atoms);
  for (let i = 0; i < atoms; i++) numbers[i] = species[i % 4];
  const wire = Array.from({ length: frames }, (_, f) => {
    const x = new Float64Array(atoms);
    const y = new Float64Array(atoms);
    const z = new Float64Array(atoms);
    for (let i = 0; i < atoms; i++) {
      const jitter = 0.2 * Math.sin(i * 0.37 + f);
      x[i] = (i % side) * 1.5 + jitter;
      y[i] = (Math.floor(i / side) % side) * 1.5 - jitter;
      z[i] = Math.floor(i / (side * side)) * 1.5 + jitter;
    }
    const column = (dtype: string, data: unknown) => ({
      dtype,
      data,
      shape: [atoms],
    });
    return {
      blocks: {
        atoms: {
          columns: {
            x: column("f64", x),
            y: column("f64", y),
            z: column("f64", z),
            atomic_number: column("u64", numbers),
          },
        },
      },
    };
  });

  const start = performance.now();
  await app.commands.execute("scene.set_trajectory", app, { frames: wire });
  const loadMs = performance.now() - start;
  const firstFrameMs = (await nextPaint()) - start;

  const memory = (
    performance as Performance & {
      measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
    }
  ).measureUserAgentSpecificMemory;
  const memoryBytes =
    crossOriginIsolated && memory
      ? (await memory.call(performance)).bytes
      : ((performance as Performance & { memory?: { usedJSHeapSize: number } })
          .memory?.usedJSHeapSize ?? 0);

  // Orbit: each paint turns the camera a little, so every frame redraws.
  let painted = 0;
  const orbit = scene.onAfterRenderObservable.add(() => {
    painted += 1;
    app.world.camera.alpha += 0.02;
  });
  const orbitStart = await nextPaint();
  painted = 0;
  let orbitEnd = orbitStart;
  while (orbitEnd - orbitStart < windowMs || painted < 3) {
    orbitEnd = await nextPaint();
  }
  scene.onAfterRenderObservable.remove(orbit);
  const rotationFps = (painted * 1000) / (orbitEnd - orbitStart);

  // Playback: step frames, each counted once the pipeline drew it and the
  // canvas painted it.
  let playbackFps = 0;
  if (frames >= 2) {
    let shown = 0;
    let index = 0;
    const playStart = performance.now();
    let playEnd = playStart;
    while (playEnd - playStart < windowMs || shown < 3) {
      index = (index + 1) % frames;
      const rendered = new Promise<void>((resolve) => {
        const done = () => {
          app.events.off("frame-rendered", done);
          resolve();
        };
        app.events.on("frame-rendered", done);
      });
      await app.seekFrame(index);
      await rendered;
      playEnd = await nextPaint();
      shown += 1;
    }
    playbackFps = (shown * 1000) / (playEnd - playStart);
  }

  return {
    result: {
      atoms,
      loadMs,
      firstFrameMs,
      rotationFps,
      playbackFps,
      memoryMB: memoryBytes / 2 ** 20,
    },
    renderer: scene.getEngine().getGlInfo().renderer,
  };
}
