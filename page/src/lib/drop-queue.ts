import type { LoadMode } from "@molcrafts/molvis-stage/io";
import {
  type DataTransferItemLike,
  DropLookupError,
  type OpenTarget,
  resolveDropTarget,
} from "./mrec-open";

interface DropFailure {
  name: string;
  error: unknown;
}

/** One queue per viewer, shared by canvas drops and explicit file opens. */
export class DropQueue {
  private tail = Promise.resolve();
  private ready = false;
  private wake?: () => void;
  private failures: DropFailure[] = [];

  constructor(
    private readonly confirm: (file: OpenTarget) => boolean | Promise<boolean>,
    private readonly dropMode: () => LoadMode,
    private readonly load: (file: OpenTarget, mode: LoadMode) => Promise<void>,
    private readonly report: (failures: DropFailure[]) => void,
    private readonly onQueued?: (name: string) => void,
  ) {}

  setReady(ready: boolean) {
    this.ready = ready;
    if (ready) {
      this.wake?.();
      this.wake = undefined;
    }
  }

  private async waitForViewer() {
    while (!this.ready) {
      await new Promise<void>((wake) => {
        this.wake = wake;
      });
    }
  }

  /** Capture every handle during the event, even if an earlier drop is pending. */
  drop(files: ArrayLike<File>, items: ArrayLike<DataTransferItemLike> = []) {
    // DataTransfer.files omits string items, so align fallback files by file index.
    const entries = Array.from(items).filter((item) => item.kind === "file");
    for (let i = 0; i < Math.max(entries.length, files.length); i++) {
      const file = files[i];
      this.enqueue(resolveDropTarget(entries[i], file), file?.name);
    }
    return this.tail;
  }

  open(file: OpenTarget) {
    return this.enqueue(Promise.resolve(file), file.name, "replace");
  }

  private enqueue(
    target: Promise<OpenTarget | null>,
    name = "the dropped item",
    mode?: LoadMode,
  ) {
    if (!this.ready) this.onQueued?.(name);
    // Observe rejections now, even if this target waits behind a long load.
    const resolved = target.catch((error: unknown) => ({ error }));
    const done = this.tail.then(async () => {
      try {
        const file = await resolved;
        if (!file) return;
        if ("error" in file) throw file.error;
        name = file.name;
        await this.waitForViewer();
        if (!(await this.confirm(file))) return;
        await this.waitForViewer();
        await this.load(file, mode ?? this.dropMode());
      } catch (error) {
        this.failures.push(
          error instanceof DropLookupError
            ? { name: error.targetName, error: error.cause }
            : { name, error },
        );
      } finally {
        // Later Stage progress replaces the overlay. Leave failures visible
        // after the last load, including failures from earlier drops.
        if (this.tail === done && this.failures.length) {
          this.report(this.failures.splice(0));
        }
      }
    });
    this.tail = done;
    return done;
  }
}
