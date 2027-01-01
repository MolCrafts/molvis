import {
  type Frame,
  MrecReader,
  type MrecSource,
} from "@molcrafts/molvis-core/molrs";
import {
  type FrameProvider,
  frameToTrajectory,
  Trajectory,
} from "../system/trajectory";
import { logger } from "../utils/logger";
import { toIoError } from "./load_error";
import { MapMrecStoreHost, sectionUpdatesAt } from "./mrec_store";
import { EmptyMrecTrajectoryError, readMrecSnapshot } from "./mrec_stream";

/** Frames kept decoded around the playhead by the sync mrec provider. */
export const MREC_FRAME_CACHE_SIZE = 16;

export interface MrecLoadResult {
  trajectory: Trajectory;
  dispose: () => void;
}

/** Defer `task` until the main thread is idle (host-injectable for tests). */
export type IdleScheduler = (task: () => void) => void;

export interface MrecLoadOptions {
  /** LRU capacity in frames; defaults to {@link MREC_FRAME_CACHE_SIZE}. */
  cacheSize?: number;
  /** Readahead scheduler; defaults to `requestIdleCallback` / `setTimeout(0)`. */
  scheduleIdle?: IdleScheduler;
}

function defaultIdleScheduler(task: () => void): void {
  const ric = (
    globalThis as { requestIdleCallback?: (cb: () => void) => number }
  ).requestIdleCallback;
  if (typeof ric === "function") ric(task);
  else setTimeout(task, 0);
}

/**
 * Bounded frame LRU for the sync mrec provider: a hit promotes the entry to
 * most-recent, so back-and-forth scrubbing stops degenerating into FIFO.
 * Eviction only drops the JS reference — never `frame.free()` (the frame may
 * still be `_lastRenderedFrame` / bound in SceneIndex; see
 * `.agents/skills/molvis-data-flow/references/molrs-handles.md`).
 */
export class MrecFrameCache {
  private readonly frames = new Map<number, Frame>();

  constructor(readonly capacity: number = MREC_FRAME_CACHE_SIZE) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(
        `mrec frame cache capacity must be >= 1, got ${capacity}`,
      );
    }
  }

  get size(): number {
    return this.frames.size;
  }

  has(index: number): boolean {
    return this.frames.has(index);
  }

  /** Cached frame, promoted to most-recently-used. */
  get(index: number): Frame | undefined {
    const frame = this.frames.get(index);
    if (frame === undefined) return undefined;
    this.frames.delete(index);
    this.frames.set(index, frame);
    return frame;
  }

  /** Insert as most-recent; evicts the least-recent entry past capacity. */
  set(index: number, frame: Frame): void {
    this.frames.delete(index);
    this.frames.set(index, frame);
    while (this.frames.size > this.capacity) {
      const oldest = this.frames.keys().next().value as number | undefined;
      if (oldest === undefined) break;
      this.frames.delete(oldest);
    }
  }

  /** Remove every entry and hand them to the caller (teardown only). */
  drain(): Frame[] {
    const frames = [...this.frames.values()];
    this.frames.clear();
    return frames;
  }
}

/** One entry from a host directory listing of an mrec store. */
export interface MrecDirent {
  name: string;
  kind: "file" | "directory";
}

/**
 * Host I/O for an mrec directory store (a Zarr-v3 tree on disk).
 *
 * Paths are POSIX, relative to the store root, and never start with `/`.
 * `list("")` lists the store root. molrs `MrecReader` opens the store;
 * the host only supplies bytes.
 */
export interface MrecDirectorySource {
  list(path: string): Promise<readonly MrecDirent[]>;
  read(path: string): Promise<Uint8Array>;
}

function joinStorePath(parent: string, name: string): string {
  if (
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    throw new Error(
      `mrec store entry name is not a single path segment: ${JSON.stringify(name)}`,
    );
  }
  return parent ? `${parent}/${name}` : name;
}

function storeRelativeKey(path: string, root: string): string {
  if (!root) return path;
  if (path === root) return "";
  const prefix = `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function openMrec(
  source: MrecSource,
  options?: MrecLoadOptions,
): MrecLoadResult {
  let reader: MrecReader | undefined;
  try {
    reader = new MrecReader(source);
    const count = reader.nFrames();
    if (count === 0) throw new EmptyMrecTrajectoryError();
    return trajectoryFromReader(reader, count, options);
  } catch (error) {
    reader?.free();
    // Depending on the record, a missing sequence can fail construction
    // or yield zero steps. Never hide a broken sequence or setup failure.
    const empty = error instanceof EmptyMrecTrajectoryError;
    if (reader && !empty) throw toIoError(error, "Cannot open mrec trajectory");
    const { sections, frame } = readMrecSnapshot(source);
    if (!empty && sections.includes("trajectory")) {
      frame?.free();
      throw toIoError(error, "Cannot open mrec trajectory");
    }
    if (!frame) throw new EmptyMrecTrajectoryError();
    const trajectory = frameToTrajectory(frame);
    return { trajectory, dispose: () => trajectory.dispose() };
  }
}

function trajectoryFromReader(
  reader: MrecReader,
  frameCount: number,
  options: MrecLoadOptions = {},
): MrecLoadResult {
  const cache = new MrecFrameCache(options.cacheSize);
  const scheduleIdle = options.scheduleIdle ?? defaultIdleScheduler;
  let disposed = false;
  let readaheadScheduled = -1;

  const decode = (index: number): Frame => {
    const frame = reader.readFrame(index);
    if (!frame) throw new Error(`mrec frame ${index} out of range`);
    cache.set(index, frame);
    return frame;
  };

  // Playback is overwhelmingly forward: after serving `i`, decode `i + 1`
  // while the main thread is idle so the next `get` is a cache hit. One
  // readahead in flight at a time; a disposed reader is never touched.
  const scheduleReadahead = (index: number): void => {
    if (index >= frameCount || cache.has(index)) return;
    if (readaheadScheduled === index) return;
    readaheadScheduled = index;
    scheduleIdle(() => {
      if (readaheadScheduled === index) readaheadScheduled = -1;
      if (disposed || cache.has(index)) return;
      try {
        decode(index);
      } catch (error) {
        logger.warn(
          `[mrec] readahead of frame ${index} failed`,
          error as Error,
        );
      }
    });
  };

  // Store index seam: block name → CSR update id per frame, straight from
  // the reader (a binary search per block, no decode). `frameUpdateKind` keeps a
  // "position" pass whenever every topology block's id is unchanged.
  const blockNames = reader.blockNames();
  const provider: FrameProvider = {
    length: frameCount,
    get(index: number): Frame {
      if (disposed) throw new Error("mrec reader has been disposed");
      const frame = cache.get(index) ?? decode(index);
      scheduleReadahead(index + 1);
      return frame;
    },
    sectionUpdates(index: number) {
      if (disposed || index < 0 || index >= frameCount) return undefined;
      return sectionUpdatesAt(reader, blockNames, index);
    },
  };

  const trajectory = Trajectory.fromProvider(provider);

  // Teardown-only free. LRU eviction deliberately refuses to free a
  // mid-life frame (it races `_lastRenderedFrame` / SceneIndex), and this
  // closure must run only AFTER the scene has been swapped off these frames:
  // `installPrimaryTrajectory` (io/index.ts) defers the outgoing file's
  // cleanup until `replaceScene` has moved `_lastRenderedFrame` onto the
  // incoming trajectory, so by the time we free here no render can deref a
  // freed molrs handle. See `.agents/skills/molvis-data-flow/references/molrs-handles.md`.
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try {
      for (const frame of cache.drain()) frame.free();
    } finally {
      reader.free();
    }
  };

  logger.info(`[mrec] Loaded ${frameCount} frame(s)`);
  return { trajectory, dispose };
}

/**
 * Load an mrec store already materialized as store-relative path → bytes.
 * Keys must not start with `/`. Backed by molrs `MrecReader`, opened
 * through a {@link MapMrecStoreHost} so the map stays the one resident copy
 * and only the byte ranges a frame decode touches cross into wasm.
 */
export function loadMrecStore(
  files: Map<string, Uint8Array>,
  options?: MrecLoadOptions,
): MrecLoadResult {
  if (files.size === 0) {
    throw new Error("mrec store is empty");
  }
  return openMrec(new MapMrecStoreHost(files), options);
}

/**
 * Load a packed `*.mrec.zip` from its bytes (`MrecReader constructor`).
 * Entries must be stored, not deflated — the reader refuses compressed
 * archives by name.
 */
export function loadMrecZip(
  bytes: Uint8Array,
  options?: MrecLoadOptions,
): MrecLoadResult {
  if (bytes.byteLength === 0) {
    throw new Error("mrec archive is empty");
  }
  return openMrec(bytes, options);
}

/**
 * A `*.mrec` store as a host hands it to the ingress, before any reader
 * exists. Three shapes, by what the host holds:
 *
 * - `files` — the whole store already in memory (VS Code extension host,
 *   molexp, a directory walked through {@link MrecDirectorySource}).
 * - `file-tree` — browser `File` handles of the store directory (File System
 *   Access API / drag-and-drop). The lazy path: inside the trajectory worker
 *   nothing but the touched chunks is ever read.
 * - `zip` — one packed `*.mrec.zip` file.
 */
export type MrecStoreInput =
  | { kind: "files"; files: Map<string, Uint8Array> }
  | { kind: "file-tree"; files: Map<string, File> }
  | { kind: "zip"; blob: Blob };

/** Structural check for the async list/read host shape. */
export function isMrecDirectorySource(
  value: MrecDirectorySource | MrecStoreInput,
): value is MrecDirectorySource {
  return (
    typeof (value as MrecDirectorySource).list === "function" &&
    typeof (value as MrecDirectorySource).read === "function"
  );
}

/** Bytes of a `Blob` as one packed `Uint8Array`. */
async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Read every `File` of a store into memory as store-relative path → bytes.
 * The main-thread fallback for the `file-tree` shape when no worker (and so
 * no `FileReaderSync`) is available.
 */
export async function readMrecFileTree(
  files: ReadonlyMap<string, File>,
): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (const [key, file] of files) out.set(key, await blobBytes(file));
  return out;
}

/**
 * Open an {@link MrecStoreInput} on the main thread through the sync
 * provider. This is the no-worker fallback: the `file-tree` shape is read
 * whole here because only a worker can read `File`s synchronously.
 */
export async function loadMrecInput(
  input: MrecStoreInput,
  options?: MrecLoadOptions,
): Promise<MrecLoadResult> {
  switch (input.kind) {
    case "files":
      return loadMrecStore(input.files, options);
    case "file-tree":
      return loadMrecStore(await readMrecFileTree(input.files), options);
    case "zip":
      return loadMrecZip(await blobBytes(input.blob), options);
  }
}

/**
 * Load an mrec store supplied as a store path → bytes record into a lazy
 * Trajectory backed by molrs's MrecReader. The returned `dispose` frees the
 * reader and its frame cache; the io ingress calls it after swapping in the
 * next trajectory.
 */
export function loadMrecFiles(
  files: Record<string, Uint8Array>,
): MrecLoadResult {
  return loadMrecStore(new Map(Object.entries(files)));
}

/**
 * Recursively read an {@link MrecDirectorySource} into store-relative path → bytes.
 * `root` is listed first; keys are relative to that root.
 */
export async function collectMrecDirectory(
  source: MrecDirectorySource,
  root = "",
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();

  const visit = async (rel: string): Promise<void> => {
    const entries = await source.list(rel);
    for (const entry of entries) {
      const path = joinStorePath(rel, entry.name);
      if (entry.kind === "directory") {
        await visit(path);
        continue;
      }
      const key = storeRelativeKey(path, root);
      if (!key) continue;
      files.set(key, await source.read(path));
    }
  };

  await visit(root);
  if (files.size === 0) {
    throw new Error("mrec store is empty");
  }
  return files;
}

/**
 * Open an mrec directory source through molrs `MrecReader`.
 * The host lists and reads; this function walks the tree and decodes frames.
 */
export async function loadMrecDirectory(
  source: MrecDirectorySource,
  root = "",
): Promise<MrecLoadResult> {
  return loadMrecStore(await collectMrecDirectory(source, root));
}
