import type { Molvis } from "@molcrafts/molvis-stage";
import { extractMessage } from "@molcrafts/molvis-stage/io";

interface TimelineApp extends Pick<Molvis, "events" | "seekFrame"> {
  readonly system: { readonly trajectory: { readonly currentIndex: number } };
}

/** One timeline's playback and manual seeks, scoped to its mounted app. */
export class TimelinePlayback {
  private playing = false;
  private seeking = false;
  private pending: number | null = null;
  private disposed = false;
  private readonly offFrame: () => void;
  private readonly offTrajectory: () => void;

  constructor(
    private readonly app: TimelineApp,
    private readonly showFrame: (index: number) => void,
    private readonly showPlaying: (playing: boolean) => void,
  ) {
    // Stage emits frame-change before seekFrame resolves. During a drag the
    // readout belongs to the newest request, even if an older frame landed.
    const sync = () => {
      if (!this.seeking && !this.disposed) {
        showFrame(app.system.trajectory.currentIndex);
      }
    };
    this.offFrame = app.events.on("frame-change", sync);
    this.offTrajectory = app.events.on("trajectory-change", sync);
    sync();
    showPlaying(false);
  }

  dispose(): void {
    this.disposed = true;
    this.pending = null;
    this.offFrame();
    this.offTrajectory();
  }

  setPlaying(playing: boolean): void {
    if (this.disposed) return;
    this.playing = playing;
    this.showPlaying(playing);
  }

  advance(totalFrames: number): Promise<void> | undefined {
    // A slow frame must finish before the clock can request its successor.
    if (!this.playing || this.seeking || this.disposed || totalFrames <= 1)
      return;
    const next = this.app.system.trajectory.currentIndex + 1;
    return this.seek(next >= totalFrames ? 0 : next);
  }

  goToFrame(index: number): Promise<void> | undefined {
    if (this.disposed) return;
    this.setPlaying(false);
    return this.seek(index);
  }

  private async seek(index: number): Promise<void> {
    this.showFrame(index);
    this.pending = index;
    if (this.seeking) return;
    this.seeking = true;
    try {
      while (this.pending !== null) {
        const target = this.pending;
        this.pending = null;
        try {
          await this.app.seekFrame(target);
        } catch (error) {
          if (this.disposed || this.pending !== null) continue;
          this.setPlaying(false);
          this.app.events.emit("status-message", {
            type: "error",
            text: `Could not load frame ${target + 1}.`,
            detail:
              extractMessage(error) ||
              "The trajectory frame could not be read.",
          });
        }
      }
    } finally {
      this.seeking = false;
      if (!this.disposed)
        this.showFrame(this.app.system.trajectory.currentIndex);
    }
  }
}
