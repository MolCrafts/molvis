import { EventEmitter } from "@molcrafts/molvis-core/events";
import type { MolvisEventMap, Trajectory } from "@molcrafts/molvis-stage";
import { expect, it } from "@rstest/core";
import { TimelinePlayback } from "../../../src/components/viewer/timeline-playback";

function timeline(currentIndex: number) {
  const events = new EventEmitter<MolvisEventMap>();
  const trajectory = { currentIndex };
  const system = { trajectory };
  const requests: {
    index: number;
    finish: (actual?: number) => void;
    fail: (error: unknown) => void;
  }[] = [];
  const app = {
    events,
    system,
    seekFrame: (index: number) =>
      new Promise<void>((resolve, reject) => {
        const source = system.trajectory;
        requests.push({
          index,
          finish(actual = index) {
            // Stage discards a read superseded by setTrajectory.
            if (source === system.trajectory) {
              source.currentIndex = actual;
              events.emit("frame-change", actual);
            }
            resolve();
          },
          fail: reject,
        });
      }),
  };
  const frames: number[] = [];
  const playing: boolean[] = [];
  const errors: MolvisEventMap["status-message"][] = [];
  events.on("status-message", (message) => errors.push(message));
  const playback = new TimelinePlayback(
    app,
    (frame) => frames.push(frame),
    (value) => playing.push(value),
  );
  return {
    playback,
    requests,
    trajectory,
    system,
    events,
    frames,
    playing,
    errors,
  };
}

it("restores the actual index on failure, reports the requested frame and lets the user retry", async () => {
  const { playback, requests, trajectory, frames, errors } = timeline(1);
  const seek = playback.goToFrame(4);
  expect(frames.at(-1)).toBe(4);
  trajectory.currentIndex = 2;
  requests[0].fail(new Error("Frame data truncated"));
  await seek;
  expect(frames.at(-1)).toBe(2);
  expect(errors).toEqual([
    {
      type: "error",
      text: "Could not load frame 5.",
      detail: "Frame data truncated",
    },
  ]);

  const retry = playback.goToFrame(4);
  requests[1].finish();
  await retry;
  expect(frames.at(-1)).toBe(4);
  expect(errors).toHaveLength(1);
});

it("coalesces scrubs and ignores stale failures and frame echoes until the newest seek settles", async () => {
  const { playback, requests, frames, errors, trajectory, events } =
    timeline(0);
  const drain = playback.goToFrame(1);
  void playback.goToFrame(2);
  void playback.goToFrame(3);
  expect(requests).toHaveLength(1);
  requests[0].fail("obsolete request");
  await Promise.resolve();
  expect(requests[1].index).toBe(3);
  expect(errors).toHaveLength(0);
  void playback.goToFrame(5);
  requests[1].finish();
  await Promise.resolve();
  expect(requests[2].index).toBe(5);
  expect(frames).toEqual([0, 1, 2, 3, 5]);
  requests[2].fail("missing frame");
  await drain;
  expect(frames.at(-1)).toBe(3);
  expect(errors.map((e) => e.detail)).toEqual(["missing frame"]);

  trajectory.currentIndex = 4;
  events.emit("frame-change", 4);
  expect(frames.at(-1)).toBe(4);
});

it("waits for each playback seek, pauses on error and resumes from the active frame", async () => {
  const { playback, requests, frames, playing, errors } = timeline(1);
  playback.setPlaying(true);
  const tick = playback.advance(3);
  void playback.advance(3);
  expect(frames.at(-1)).toBe(2);
  requests[0].fail({ message: "bad offset" });
  await tick;
  expect(playing.at(-1)).toBe(false);
  expect(frames.at(-1)).toBe(1);
  expect(errors[0].detail).toBe("bad offset");
  void playback.advance(3);
  expect(requests).toHaveLength(1);

  playback.setPlaying(true);
  const retry = playback.advance(3);
  requests[1].finish();
  await retry;
  const wrap = playback.advance(3);
  requests[2].finish();
  await wrap;
  expect(requests.map((r) => r.index)).toEqual([2, 2, 0]);
  expect(frames.at(-1)).toBe(0);
});

it("a manual seek wins over slow playback and reconciles even a clamped result", async () => {
  const { playback, requests, playing, frames, errors } = timeline(0);
  playback.setPlaying(true);
  const tick = playback.advance(8);
  void playback.goToFrame(7);
  requests[0].fail("old");
  await Promise.resolve();
  requests[1].finish(6);
  await tick;
  expect(frames.at(-1)).toBe(6);
  expect(playing.at(-1)).toBe(false);
  expect(errors).toHaveLength(0);
});

it("discards queued work, events and late completions when the app is replaced or unmounted", async () => {
  const old = timeline(0);
  const stale = old.playback.goToFrame(1);
  void old.playback.goToFrame(2);
  old.playback.dispose();

  const next = timeline(3);
  const seek = next.playback.goToFrame(4);
  old.requests[0].fail("old app closed");
  await stale;
  old.events.emit("frame-change", 0);
  expect(old.requests).toHaveLength(1);
  expect(old.frames).toEqual([0, 1, 2]);
  expect(old.errors).toHaveLength(0);
  expect(next.frames).toEqual([3, 4]);

  next.playback.dispose();
  next.requests[0].finish(2);
  await seek;
  expect(next.frames).toEqual([3, 4]);
});

it("shows a replacement trajectory immediately and never seeks it with the previous file's queued controls", async () => {
  const { playback, requests, system, events, frames, errors } = timeline(0);
  const drain = playback.goToFrame(1);
  void playback.goToFrame(2);

  // Replacing a multi-frame file keeps the same app and timeline mounted.
  system.trajectory = { currentIndex: 0 };
  events.emit("trajectory-change", system.trajectory as Trajectory);
  events.emit("frame-change", 0);
  const atReplacement = frames.at(-1);
  requests[0].finish();
  await Promise.resolve();
  requests[1]?.finish();
  await drain;
  expect({
    atReplacement,
    requested: requests.map((request) => request.index),
    active: system.trajectory.currentIndex,
    displayed: frames.at(-1),
    errors,
  }).toEqual({
    atReplacement: 0,
    requested: [1],
    active: 0,
    displayed: 0,
    errors: [],
  });
});

it("keeps the newest queued control when the same trajectory grows", async () => {
  const { playback, requests, trajectory, events, frames } = timeline(0);
  const drain = playback.goToFrame(1);
  void playback.goToFrame(2);
  events.emit("trajectory-change", trajectory as Trajectory);
  expect(frames.at(-1)).toBe(2);
  requests[0].finish();
  await Promise.resolve();
  expect(requests[1].index).toBe(2);
  requests[1].finish();
  await drain;
  expect(trajectory.currentIndex).toBe(2);
  expect(frames.at(-1)).toBe(2);
});

it("lets a replacement start seeking before the old playback request rejects", async () => {
  const { playback, requests, system, events, frames, playing, errors } =
    timeline(0);
  playback.setPlaying(true);
  const old = playback.advance(5);
  system.trajectory = { currentIndex: 2 };
  events.emit("trajectory-change", system.trajectory as Trajectory);
  expect(frames.at(-1)).toBe(2);
  expect(playing.at(-1)).toBe(false);

  playback.setPlaying(true);
  const next = playback.advance(5);
  expect(requests.map((request) => request.index)).toEqual([1, 3]);
  requests[0].fail("old file closed");
  await old;
  expect(errors).toHaveLength(0);
  expect(frames.at(-1)).toBe(3);
  expect(playing.at(-1)).toBe(true);
  void playback.advance(5);
  expect(requests).toHaveLength(2);
  requests[1].finish();
  await next;
  expect(system.trajectory.currentIndex).toBe(3);
});
