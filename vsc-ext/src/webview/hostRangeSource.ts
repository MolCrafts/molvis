/**
 * Webview-side range source. Implements the injected face
 * {@link HostRangeSource} expects: `size` + `readRange` over postMessage.
 *
 * Ranges are half-open `[start, end)` in **bytes**. Late `bytes` for an
 * unknown `fetchId` are ignored.
 */

import type {
  HostToWebviewMessage,
  LoadMode,
  WebviewToHostMessage,
} from "../protocol";

/**
 * Coerce a host `bytes` payload into a packed `Uint8Array`.
 *
 * VS Code IPC sometimes delivers `ArrayBuffer`, a `Buffer` JSON shape
 * `{ type: "Buffer", data: number[] }`, or a view onto a pooled buffer.
 * Anything else is `null` so the caller can fail the fetch instead of
 * hanging the worker.
 */
export function asHostBytes(data: unknown): Uint8Array | null {
  if (data == null) return null;
  if (data instanceof Uint8Array) {
    return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
      ? data
      : data.slice();
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(
      view.buffer,
      view.byteOffset,
      view.byteLength,
    ).slice();
  }
  if (typeof data === "object") {
    const rec = data as { type?: unknown; data?: unknown };
    if (rec.type === "Buffer" && Array.isArray(rec.data)) {
      return Uint8Array.from(rec.data as number[]);
    }
  }
  return null;
}

/** One scene's reads. Only outstanding requests keep a source alive. */
class SceneReads {
  closed?: Error;
  readonly pending = new Map<
    number,
    {
      source: WebviewHostRangeSource;
      resolve: (data: Uint8Array) => void;
      reject: (err: Error) => void;
    }
  >();

  close(reason: string): void {
    this.closed = new Error(reason);
    for (const read of this.pending.values()) read.reject(this.closed);
    this.pending.clear();
  }
}

export class WebviewHostRangeSource {
  readonly kind = "host" as const;
  // Replies carry only a fetchId, even across bridge recreation in Page.
  private static nextFetchId = 1;

  constructor(
    private readonly uri: string,
    private readonly totalBytes: number,
    private readonly post: (message: WebviewToHostMessage) => void,
    private readonly reads = new SceneReads(),
  ) {}

  size(): Promise<number> {
    return Promise.resolve(this.totalBytes);
  }

  readRange(start: number, end: number): Promise<Uint8Array> {
    if (this.reads.closed) return Promise.reject(this.reads.closed);
    const fetchId = WebviewHostRangeSource.nextFetchId++;
    return new Promise<Uint8Array>((resolve, reject) => {
      this.reads.pending.set(fetchId, { source: this, resolve, reject });
      try {
        this.post({ type: "readRange", uri: this.uri, start, end, fetchId });
      } catch (error) {
        this.reads.pending.delete(fetchId);
        reject(error);
      }
    });
  }

  private take(fetchId: number) {
    const read = this.reads.pending.get(fetchId);
    if (read?.source !== this) return;
    this.reads.pending.delete(fetchId);
    return read;
  }

  /** Deliver a host `bytes` payload. Unknown fetchIds are a no-op. */
  deliver(fetchId: number, data: Uint8Array): void {
    this.take(fetchId)?.resolve(data);
  }

  fail(fetchId: number, message: string): void {
    this.take(fetchId)?.reject(new Error(message));
  }

  cancel(fetchId: number): void {
    const pending = this.take(fetchId);
    if (!pending) return;
    pending.reject(new Error("cancelled"));
    this.post({ type: "cancelRange", fetchId });
  }
}

/** All streamed sources still readable by one Stage bridge. */
export class WebviewHostRanges {
  /** The scene on screen first, then replacements still loading. */
  private scenes = [new SceneReads()];

  constructor(private readonly post: (message: WebviewToHostMessage) => void) {}

  /**
   * Run one load. Extend and augment keep reading the scene's sources next to
   * the new one. A replacement retires the older scenes once it has loaded, so
   * a failed one leaves the scene on screen seekable.
   */
  async load<T>(
    mode: LoadMode | undefined,
    task: (
      open: (
        file: Pick<
          Extract<HostToWebviewMessage, { type: "openUri" }>,
          "uri" | "size"
        >,
      ) => WebviewHostRangeSource,
    ) => Promise<T>,
  ): Promise<T> {
    const replaces = (mode ?? "replace") === "replace";
    const disposed = this.scenes.length === 0;
    const scene =
      replaces || disposed
        ? new SceneReads()
        : this.scenes[this.scenes.length - 1];
    if (disposed) scene.close(DISPOSED);
    else if (replaces) this.scenes.push(scene);
    try {
      const result = await task(
        ({ uri, size }) =>
          new WebviewHostRangeSource(uri, size, this.post, scene),
      );
      if (replaces) this.retire(this.scenes.indexOf(scene));
      return result;
    } catch (error) {
      const at = this.scenes.indexOf(scene);
      if (replaces && at >= 0) this.scenes.splice(at, 1);
      if (replaces) scene.close("Trajectory source failed to load");
      throw error;
    }
  }

  receive({
    fetchId,
    data,
    error,
  }: Extract<HostToWebviewMessage, { type: "bytes" }>): void {
    const source = this.scenes
      .map((scene) => scene.pending.get(fetchId)?.source)
      .find((found) => found !== undefined);
    if (!source) return;
    const bytes = error ? null : asHostBytes(data);
    if (bytes) source.deliver(fetchId, bytes);
    else source.fail(fetchId, error || "byte-range payload was not binary");
  }

  dispose(): void {
    for (const scene of this.scenes) scene.close(DISPOSED);
    this.scenes = [];
  }

  private retire(count: number): void {
    if (count <= 0) return;
    for (const scene of this.scenes.splice(0, count)) {
      scene.close("Trajectory source was replaced");
    }
  }
}

const DISPOSED = "Stage host bridge was disposed";
