/** Real-time WebM export from the live canvas, without per-frame GPU readback. */
import { downloadBlob } from "@molcrafts/molvis-core/save-file";
import type { Molvis } from "@molcrafts/molvis-stage";

const WEBM_MIME_CANDIDATES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
] as const;

function pickMimeType() {
  return WEBM_MIME_CANDIDATES.find((mime) =>
    globalThis.MediaRecorder?.isTypeSupported(mime),
  );
}

export function canEncodeVideo(
  canvas = globalThis.HTMLCanvasElement?.prototype,
): boolean {
  return typeof canvas?.captureStream === "function" && !!pickMimeType();
}

// Both the recorder and the render scheduler can stop producing events.
// Bound those waits, and make even long turntables interruptible.
async function wait(
  ms: number,
  signal?: AbortSignal,
  event?: { ready: Promise<void>; timeout: string },
): Promise<void> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const elapsed = new Promise<void>((resolve, reject) => {
    abort = () => reject(signal?.reason);
    signal?.addEventListener("abort", abort);
    timer = setTimeout(() => {
      if (event) reject(new Error(event.timeout));
      else resolve();
    }, ms);
  });
  try {
    await (event ? Promise.race([elapsed, event.ready]) : elapsed);
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

interface VideoOptions {
  fps: number;
  filename?: string;
  signal?: AbortSignal;
}

async function recordCanvas(
  canvas: HTMLCanvasElement,
  fps: number,
  signal: AbortSignal | undefined,
  play: (signal: AbortSignal, stream: MediaStream) => Promise<void>,
): Promise<Blob> {
  signal?.throwIfAborted();
  const mimeType = pickMimeType();
  if (!mimeType || !canvas?.captureStream) {
    throw new Error("WebM recording is not supported in this browser");
  }

  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  const stream = canvas.captureStream(fps);
  try {
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    recorder.ondataavailable = ({ data }) => {
      if (data.size) chunks.push(data);
    };
    recorder.onerror = (event) => {
      const cause = "error" in event && event.error;
      controller.abort(cause || new Error("Video recorder failed"));
    };
    let finishing = false;
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => {
        if (!finishing)
          controller.abort(new Error("Video recorder stopped early"));
        resolve();
      };
    });

    signal?.addEventListener("abort", cancel);
    recorder.start();
    try {
      await play(controller.signal, stream);
      controller.signal.throwIfAborted();
      finishing = true;
      recorder.stop();
      await wait(30_000, controller.signal, {
        ready: stopped,
        timeout: "Video recorder did not finish",
      });
      controller.signal.throwIfAborted();
      if (!chunks.length) throw new Error("Video recorder produced no data");
      return new Blob(chunks, { type: mimeType });
    } finally {
      if (recorder.state !== "inactive") recorder.stop();
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    for (const track of stream.getTracks()) track.stop();
  }
}

export async function recordTurntableVideo(
  app: Molvis,
  opts: VideoOptions & { duration: number; revolutions: number },
  download = downloadBlob,
): Promise<void> {
  const animator = app.world.cameraAnimator;
  const blob = await recordCanvas(
    app.canvas,
    opts.fps,
    opts.signal,
    async (signal) => {
      try {
        animator.play(
          animator.buildTurntable({
            duration: opts.duration,
            revolutions: opts.revolutions,
          }),
        );
        await wait(opts.duration * 1000, signal);
      } finally {
        animator.stop();
      }
    },
  );
  opts.signal?.throwIfAborted();
  download(blob, opts.filename ?? "molvis-turntable.webm");
}

// A frame-rendered event can belong to an earlier scrub even after the
// playhead moves. Wait on Stage's actual render queue before sampling.
async function seekForCapture(
  app: Molvis,
  index: number,
  signal?: AbortSignal,
  track?: CanvasCaptureMediaStreamTrack,
) {
  signal?.throwIfAborted();
  const trajectory = app.system.trajectory;
  // On cancellation the restoring seek supersedes any in-flight Stage load.
  await wait(30_000, signal, {
    ready: app.seekFrame(index, { waitForRender: true }),
    timeout: `Frame ${index + 1} did not render`,
  });
  // Align the canvas handoff with a display refresh. Hosts without an
  // animation clock use the nominal 60 Hz refresh interval.
  if (typeof requestAnimationFrame === "function") {
    await wait(30_000, signal, {
      ready: new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      ),
      timeout: "Canvas did not refresh",
    });
  } else {
    await wait(1000 / 60, signal);
  }
  signal?.throwIfAborted();
  if (
    app.system.trajectory !== trajectory ||
    trajectory.currentIndex !== index
  ) {
    throw new Error(`Could not seek to frame ${index + 1}`);
  }
  track?.requestFrame();
  app.world.renderOnce();
}

/** Inclusive, zero-based range. Only the currently indexed window is playable. */
export async function recordTrajectoryVideo(
  app: Molvis,
  opts: VideoOptions & { first: number; last: number; step: number },
  download = downloadBlob,
): Promise<void> {
  const { first, last, step, fps, signal } = opts;
  const trajectory = app.system.trajectory;
  const { indexedLength, currentIndex } = trajectory;
  if (indexedLength < 2)
    throw new Error("Load a trajectory with at least two frames");
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 0 ||
    last < first ||
    last >= indexedLength
  ) {
    throw new RangeError(`Choose frames in order from 1 to ${indexedLength}`);
  }
  if (!Number.isInteger(step) || step < 1) {
    throw new RangeError("Frame step must be a whole number of at least 1");
  }
  if (!Number.isFinite(fps) || fps <= 0)
    throw new RangeError("Frame rate must be positive");
  signal?.throwIfAborted();

  // Draw the first requested frame before captureStream can sample the canvas.
  let blob: Blob;
  try {
    await seekForCapture(app, first, signal);
    const manual =
      typeof globalThis.CanvasCaptureMediaStreamTrack?.prototype
        .requestFrame === "function";
    blob = await recordCanvas(
      app.canvas,
      manual ? 0 : fps,
      signal,
      async (active, stream) => {
        const track = manual
          ? (stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack)
          : undefined;
        // A new canvas stream requests its first frame automatically. Walk lazily
        // so a long streaming trajectory never needs an array of frame numbers.
        await wait(1000 / fps, active);
        for (let index = first + step; index <= last; index += step) {
          await seekForCapture(app, index, active, track);
          await wait(1000 / fps, active);
        }
      },
    );
  } finally {
    if (app.system.trajectory === trajectory) {
      await seekForCapture(app, currentIndex);
    }
  }
  signal?.throwIfAborted();
  download(blob, opts.filename ?? "molvis-trajectory.webm");
}
