import { EventEmitter } from "@molcrafts/molvis-core/events";
import type { Molvis } from "@molcrafts/molvis-stage";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  rstest,
} from "@rstest/core";
import {
  canEncodeVideo,
  recordTrajectoryVideo,
  recordTurntableVideo,
} from "../../../../src/ui/modes/view/gif-encode";

const range = { first: 1, last: 6, step: 2, fps: 10 };

function viewer() {
  const events = new EventEmitter<{ "frame-rendered": undefined }>();
  const trajectory = { currentIndex: 4, indexedLength: 7 };
  const seeks: number[] = [];
  const captured: number[] = [];
  let rendered = trajectory.currentIndex;
  const video = {
    stop: rstest.fn(),
    requestFrame: () => captured.push(rendered),
  };
  const second = { stop: rstest.fn() };
  const captureStream = rstest.fn(() => ({
    getTracks: () => [video, second],
    getVideoTracks: () => [video],
  }));
  const animator = {
    buildTurntable: rstest.fn(),
    play: rstest.fn(),
    stop: rstest.fn(),
  };
  const app = {
    events,
    canvas: { captureStream },
    system: { trajectory },
    world: { cameraAnimator: animator, renderOnce: rstest.fn() },
    async seekFrame(index: number) {
      seeks.push(index);
      if (index === trajectory.currentIndex) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
      trajectory.currentIndex = index;
      // Stage schedules a draw separately from the frame load.
      setTimeout(() => {
        rendered = index;
        events.emit("frame-rendered", undefined);
      }, 15);
    },
  } as unknown as Molvis;

  const recorder = {
    state: "inactive",
    ondataavailable: (_event: { data: Blob }) => {},
    onerror: (_event: { error: Error }) => {},
    onstop: () => {},
    start: rstest.fn(() => {
      recorder.state = "recording";
      captured.push(rendered);
    }),
    stop: rstest.fn(() => {
      recorder.state = "inactive";
      // Final data is delivered asynchronously before the stop event.
      setTimeout(() => {
        recorder.ondataavailable({ data: new Blob(["end"]) });
        recorder.onstop();
      }, 5);
    }),
  };
  function MediaRecorder() {
    return recorder;
  }
  MediaRecorder.isTypeSupported = (mime: string) =>
    mime === "video/webm;codecs=vp8";
  rstest.stubGlobal("MediaRecorder", MediaRecorder);
  rstest.stubGlobal("CanvasCaptureMediaStreamTrack", { prototype: video });
  const download = rstest.fn<(blob: Blob, filename: string) => void>();
  function expectStopped() {
    expect(recorder.stop).toHaveBeenCalledTimes(1);
    expect(video.stop).toHaveBeenCalledTimes(1);
    expect(second.stop).toHaveBeenCalledTimes(1);
  }
  return {
    app,
    animator,
    trajectory,
    seeks,
    captured,
    rendered: () => rendered,
    captureStream,
    recorder,
    download,
    expectStopped,
  };
}

beforeEach(() => {
  rstest.useFakeTimers();
});

afterEach(() => {
  rstest.useRealTimers();
  rstest.unstubAllGlobals();
});

describe("Export trajectory", () => {
  for (const first of [1, 2]) {
    it(`waits for frame ${first} with a timeline draw of frame 2 still pending`, async () => {
      const v = viewer();
      const scrub = v.app.seekFrame(2);
      await rstest.advanceTimersByTimeAsync(10);
      await scrub;
      expect(v.trajectory.currentIndex).toBe(2);
      expect(v.rendered()).toBe(4);

      const result = recordTrajectoryVideo(
        v.app,
        { ...range, first },
        v.download,
      );
      await rstest.advanceTimersByTimeAsync(500);
      await result;
      expect(v.captured).toEqual([first, first + 2, first + 4]);
      expect(v.download).toHaveBeenCalledTimes(1);
    });
  }

  for (const interrupt of ["cancel", "recorder error"]) {
    it(`waits for the original frame to draw after ${interrupt} during a pending draw`, async () => {
      const v = viewer();
      const controller = new AbortController();
      const seek = v.app.seekFrame;
      v.app.seekFrame = async (index) => {
        await seek(index);
        if (index !== 3) return;
        if (interrupt === "cancel") controller.abort();
        else v.recorder.onerror({ error: new Error("Encoder crashed") });
      };
      const result = recordTrajectoryVideo(
        v.app,
        { ...range, signal: controller.signal },
        v.download,
      );
      // A late draw after rejection must not hide the frame shown at rejection.
      const atRejection = result.catch((error) => ({
        error,
        rendered: v.rendered(),
      }));
      await rstest.advanceTimersByTimeAsync(500);
      v.expectStopped();
      expect(v.download).not.toHaveBeenCalled();
      expect(await atRejection).toMatchObject({
        error:
          interrupt === "cancel"
            ? { name: "AbortError" }
            : { message: "Encoder crashed" },
        rendered: 4,
      });
    });
  }

  it("waits for Stage completion even if an earlier draw fires many refreshes before it", async () => {
    const v = viewer();
    const seek = v.app.seekFrame;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    v.app.seekFrame = async (index, options) => {
      await seek(index);
      if (options?.waitForRender && index === range.first) await pending;
    };
    const result = recordTrajectoryVideo(v.app, range, v.download);
    await rstest.advanceTimersByTimeAsync(500);
    expect(v.recorder.start).not.toHaveBeenCalled();
    finish();
    await rstest.advanceTimersByTimeAsync(500);
    await result;
    expect(v.captured).toEqual([1, 3, 5]);
  });

  it("waits for each seek and draw, combines chunks, and restores before downloading", async () => {
    const v = viewer();
    expect(canEncodeVideo(v.app.canvas)).toBe(true);
    const result = recordTrajectoryVideo(v.app, range, v.download);
    await rstest.advanceTimersByTimeAsync(20);
    expect(v.recorder.start).not.toHaveBeenCalled();
    await rstest.advanceTimersByTimeAsync(10);
    v.recorder.ondataavailable({ data: new Blob(["start"]) });
    await rstest.advanceTimersByTimeAsync(350);
    expect(v.download).not.toHaveBeenCalled();
    await rstest.advanceTimersByTimeAsync(50);
    await result;
    expect(v.seeks).toEqual([1, 3, 5, 4]);
    expect(v.captured).toEqual([1, 3, 5]);
    expect(v.trajectory.currentIndex).toBe(4);
    v.expectStopped();
    expect(v.download).toHaveBeenCalledTimes(1);
    const [blob, name] = v.download.mock.calls[0];
    expect(name).toBe("molvis-trajectory.webm");
    expect(blob.type).toBe("video/webm;codecs=vp8");
    expect(await blob.text()).toBe("startend");
  });

  it("handles a first frame already on screen and an inclusive last frame", async () => {
    const v = viewer();
    const result = recordTrajectoryVideo(
      v.app,
      { ...range, first: 4 },
      v.download,
    );
    await rstest.advanceTimersByTimeAsync(300);
    await result;
    expect(v.captured).toEqual([4, 6]);
    expect(v.seeks).toEqual([4, 6, 4]);
  });

  it("rejects a failed seek and discards even nonempty partial data", async () => {
    const v = viewer();
    const seek = v.app.seekFrame;
    v.app.seekFrame = async (index) => {
      if (index === 3) throw new Error("Missing trajectory block");
      await seek(index);
    };
    const result = recordTrajectoryVideo(v.app, range, v.download);
    const rejected = expect(result).rejects.toThrow("Missing trajectory block");
    await rstest.advanceTimersByTimeAsync(200);
    await rejected;
    expect(v.trajectory.currentIndex).toBe(4);
    v.expectStopped();
    expect(v.download).not.toHaveBeenCalled();
  });

  it("stops and restores on cancellation while waiting for a draw", async () => {
    const v = viewer();
    const controller = new AbortController();
    const result = recordTrajectoryVideo(
      v.app,
      { ...range, signal: controller.signal },
      v.download,
    );
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await rstest.advanceTimersByTimeAsync(140);
    expect(v.trajectory.currentIndex).toBe(3);
    controller.abort();
    await rstest.advanceTimersByTimeAsync(40);
    await rejected;
    expect(v.seeks).toEqual([1, 3, 4]);
    expect(v.trajectory.currentIndex).toBe(4);
    v.expectStopped();
    expect(v.download).not.toHaveBeenCalled();
  });

  it("can cancel an in-flight load without waiting for the reader", async () => {
    const v = viewer();
    const seek = v.app.seekFrame;
    v.app.seekFrame = (index) =>
      index === 3 ? new Promise<void>(() => {}) : seek(index);
    const controller = new AbortController();
    const result = recordTrajectoryVideo(
      v.app,
      { ...range, signal: controller.signal },
      v.download,
    );
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await rstest.advanceTimersByTimeAsync(140);
    controller.abort();
    await rstest.advanceTimersByTimeAsync(40);
    await rejected;
    expect(v.trajectory.currentIndex).toBe(4);
    v.expectStopped();
    expect(v.download).not.toHaveBeenCalled();
  });

  it("surfaces recorder errors even if partial output is available", async () => {
    const v = viewer();
    const result = recordTrajectoryVideo(v.app, range, v.download);
    const rejected = expect(result).rejects.toThrow("Encoder crashed");
    await rstest.advanceTimersByTimeAsync(40);
    v.recorder.ondataavailable({ data: new Blob(["partial"]) });
    v.recorder.onerror({ error: new Error("Encoder crashed") });
    await rstest.advanceTimersByTimeAsync(50);
    await rejected;
    expect(v.seeks).toEqual([1, 4]);
    expect(v.trajectory.currentIndex).toBe(4);
    v.expectStopped();
    expect(v.download).not.toHaveBeenCalled();
  });

  it("rejects a recording with only empty chunks", async () => {
    const v = viewer();
    v.recorder.stop.mockImplementation(() => {
      v.recorder.state = "inactive";
      v.recorder.ondataavailable({ data: new Blob() });
      v.recorder.onstop();
    });
    const result = recordTrajectoryVideo(v.app, range, v.download);
    const rejected = expect(result).rejects.toThrow(/no data/);
    await rstest.advanceTimersByTimeAsync(500);
    await rejected;
    expect(v.trajectory.currentIndex).toBe(4);
    v.expectStopped();
    expect(v.download).not.toHaveBeenCalled();
  });

  it("rejects bad ranges, steps and single-frame scenes before seeking or recording", async () => {
    const v = viewer();
    for (const invalid of [
      { first: -1 },
      { last: 7 },
      { first: 4, last: 3 },
      { first: 0.5 },
      { step: 0 },
      { step: 1.5 },
    ]) {
      await expect(
        recordTrajectoryVideo(v.app, { ...range, ...invalid }, v.download),
      ).rejects.toThrow(RangeError);
    }
    v.trajectory.indexedLength = 1;
    await expect(
      recordTrajectoryVideo(v.app, { ...range, first: 0, last: 0 }, v.download),
    ).rejects.toThrow(/at least two/);
    expect(v.seeks).toEqual([]);
    expect(v.captureStream).not.toHaveBeenCalled();
    expect(v.download).not.toHaveBeenCalled();
  });
});

it("also stops the turntable camera and tracks when the recorder fails", async () => {
  const v = viewer();
  const result = recordTurntableVideo(
    v.app,
    { duration: 8, revolutions: 1, fps: 30 },
    v.download,
  );
  v.recorder.onerror({ error: new Error("Codec failed") });
  await expect(result).rejects.toThrow("Codec failed");
  expect(v.animator.stop).toHaveBeenCalledTimes(1);
  v.expectStopped();
  expect(v.download).not.toHaveBeenCalled();
});
