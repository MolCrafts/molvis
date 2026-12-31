/**
 * Browser-origin persistent storage shared by every MolVis engine.
 *
 * Single owner of the molvis OPFS namespace: everything persisted under
 * the user's origin lives at `/molvis/v1/<bucket>/<key>`. Bumping the
 * version segment lets formats evolve without leaking stale files — a
 * release that needs `v2` ignores `v1`, and {@link clearOpfsCache} is the
 * maintenance pass that removes whatever earlier versions left behind.
 *
 * This lives in `core` rather than an engine because `sketch` and `stage`
 * are peers that must not import each other, so anything both can use has
 * to sit below them. Engine-specific *contents* stay with their engine —
 * stage owns the trajectory index sidecar (`.molidx`) and its codec; core
 * owns only the namespace, the byte bucket, and the sweep helpers.
 *
 * All entry points return `null` (or a zeroed usage) when OPFS is
 * unavailable — older browsers, extension-only contexts, ServiceWorker
 * scopes that opted out. Callers treat that as "no cache" and degrade
 * gracefully; the data still loads, just without the fast path.
 *
 * Diagnostics go to `console.warn` rather than a logging library: core
 * carries exactly one dependency on purpose, and this subpath must stay
 * tree-shakeable for consumers that never touch OPFS.
 */

const ROOT_DIR = "molvis";
const VERSION_DIR = "v1";
const LOG_TAG = "[molvis:opfs]";

export type OpfsBucket = "idx" | "blob";

/** Every bucket MolVis writes; the sweep helpers iterate this. */
export const OPFS_BUCKETS: readonly OpfsBucket[] = ["idx", "blob"];

/**
 * The origin's `StorageManager`, or `null` where OPFS is unavailable.
 *
 * `getDirectory` is typed as always-present, but is genuinely missing in
 * older browsers and some extension/worker scopes — hence the runtime
 * probe through an optional-typed view rather than `storage?.getDirectory`,
 * which the compiler rightly flags as always true.
 */
function storageManager(): StorageManager | null {
  if (typeof navigator === "undefined") return null;
  const storage = (navigator as Navigator & { storage?: StorageManager })
    .storage as (StorageManager & { getDirectory?: unknown }) | undefined;
  return typeof storage?.getDirectory === "function"
    ? (storage as StorageManager)
    : null;
}

export async function getOpfsRoot(): Promise<FileSystemDirectoryHandle | null> {
  const storage = storageManager();
  if (!storage) return null;
  try {
    const root = await storage.getDirectory();
    const molvis = await root.getDirectoryHandle(ROOT_DIR, { create: true });
    return await molvis.getDirectoryHandle(VERSION_DIR, { create: true });
  } catch (err) {
    console.warn(`${LOG_TAG} failed to open root: ${describeErr(err)}`);
    return null;
  }
}

export async function getOpfsBucket(
  bucket: OpfsBucket,
): Promise<FileSystemDirectoryHandle | null> {
  const root = await getOpfsRoot();
  if (!root) return null;
  try {
    return await root.getDirectoryHandle(bucket, { create: true });
  } catch (err) {
    console.warn(
      `${LOG_TAG} failed to open bucket '${bucket}': ${describeErr(err)}`,
    );
    return null;
  }
}

// OPFS creates an empty file before the first writable stream opens. Only
// a committed empty blob needs a marker. "!" cannot occur in a safeKey.
function emptyBlobMarker(filename: string): string {
  return `!${filename}`;
}

// The data file and its empty marker are one cache entry. Keep each mutation
// exclusive from the initial lookup through close and marker publication.
const pendingBlobMutations = new Map<string, Promise<void>>();

async function withBlobLock(
  filename: string,
  mutate: () => Promise<void>,
): Promise<void> {
  const locks = globalThis.navigator?.locks;
  if (locks) {
    await locks.request(`${ROOT_DIR}/${VERSION_DIR}/blob/${filename}`, mutate);
    return;
  }

  // Without Web Locks, serialize callers in this realm. A failed write
  // must not prevent the next queued write or eviction from running.
  const previous = pendingBlobMutations.get(filename) ?? Promise.resolve();
  const current = previous.then(mutate, mutate);
  pendingBlobMutations.set(filename, current);
  try {
    await current;
  } finally {
    if (pendingBlobMutations.get(filename) === current) {
      pendingBlobMutations.delete(filename);
    }
  }
}

/**
 * Best-effort `getFileHandle` returning `null` for a missing bucket, a
 * missing file or an uncommitted blob. Unexpected errors surface via the
 * console so the caller can stay terse.
 */
export async function getFileIfExists(
  bucket: OpfsBucket,
  filename: string,
): Promise<FileSystemFileHandle | null> {
  const dir = await getOpfsBucket(bucket);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(filename);
    if (bucket === "blob" && (await handle.getFile()).size === 0) {
      await dir.getFileHandle(emptyBlobMarker(filename));
    }
    return handle;
  } catch (err) {
    if (!isNotFound(err)) {
      console.warn(
        `${LOG_TAG} '${bucket}/${filename}' open failed: ${describeErr(err)}`,
      );
    }
    return null;
  }
}

/**
 * Idempotent `removeEntry`: missing keys — and missing buckets — are not
 * an error. Other failures surface via the console.
 */
export async function removeEntryIfExists(
  bucket: OpfsBucket,
  filename: string,
): Promise<void> {
  async function remove() {
    const dir = await getOpfsBucket(bucket);
    if (!dir) return;
    if (bucket === "blob") {
      // Never leave a marker that could validate a later failed first write.
      await dir.removeEntry(emptyBlobMarker(filename)).catch((err) => {
        if (!isNotFound(err)) throw err;
      });
    }
    await dir.removeEntry(filename);
  }
  try {
    if (bucket === "blob") await withBlobLock(filename, remove);
    else await remove();
  } catch (err) {
    if (!isNotFound(err)) {
      console.warn(
        `${LOG_TAG} '${bucket}/${filename}' evict failed: ${describeErr(err)}`,
      );
    }
  }
}

/** What a cache sweep found, or freed. */
export interface OpfsCacheUsage {
  files: number;
  bytes: number;
}

/**
 * Measure everything MolVis holds in OPFS across all buckets.
 *
 * Counts the *current* version root only; {@link clearOpfsCache} is what
 * reaches stale ones.
 */
export async function readOpfsCacheUsage(): Promise<OpfsCacheUsage> {
  const usage: OpfsCacheUsage = { files: 0, bytes: 0 };
  const root = await getOpfsRoot();
  if (!root) return usage;

  for (const bucket of OPFS_BUCKETS) {
    const dir = await getOpfsBucket(bucket);
    if (!dir) continue;
    for await (const handle of dir.values()) {
      if (handle.kind !== "file") continue;
      try {
        const file = await (handle as FileSystemFileHandle).getFile();
        usage.files += 1;
        usage.bytes += file.size;
      } catch (err) {
        // A concurrent eviction is expected; anything else is worth a line.
        if (!isNotFound(err)) {
          console.warn(
            `${LOG_TAG} '${bucket}/${handle.name}' stat failed: ${describeErr(err)}`,
          );
        }
      }
    }
  }
  return usage;
}

/**
 * Delete the whole MolVis OPFS namespace and report what was freed.
 *
 * Removes `/molvis` outright instead of walking the current version's
 * buckets, so roots orphaned by an older release go with it.
 *
 * Everything stored here is derived: index sidecars and cached request
 * bytes are rebuilt on the next load, just more slowly. That is why this
 * is a plain action rather than an undoable command — there is no prior
 * state to restore.
 */
export async function clearOpfsCache(): Promise<OpfsCacheUsage> {
  const usage = await readOpfsCacheUsage();
  const storage = storageManager();
  if (!storage) return usage;
  try {
    const root = await storage.getDirectory();
    await root.removeEntry(ROOT_DIR, { recursive: true });
  } catch (err) {
    if (!isNotFound(err)) {
      console.warn(`${LOG_TAG} cache clear failed: ${describeErr(err)}`);
      throw err;
    }
  }
  return usage;
}

/** True when an OPFS handle threw because the entry did not exist. */
export function isNotFound(err: unknown): boolean {
  if (!err) return false;
  return (err as { name?: string }).name === "NotFoundError";
}

/**
 * Filesystem-safe key — strips characters that may not round-trip on
 * every platform. File fingerprints already use safe characters, but
 * callers can also supply arbitrary keys.
 */
export function safeKey(fingerprint: string): string {
  return fingerprint.replace(/[^A-Za-z0-9._%-]/g, "_");
}

export type Fingerprint = string;

/**
 * Fingerprint a source file so the cache can recognise it across page
 * reloads. This uses metadata only: changing the contents without
 * changing the name, size or mtime can still leave a stale entry.
 *
 * Anonymous `Blob`s (no name, no mtime) cannot be fingerprinted
 * reliably; callers branch on `file instanceof File` and skip caching.
 */
export function fingerprintFile(file: File, kind: string): Fingerprint {
  // FNV-1a (64-bit) keeps even long Unicode names within the OPFS filename
  // limit, including Stage's .molidx suffix. Frame the two strings before
  // hashing so delimiters and filesystem sanitization can't merge them.
  const identity = JSON.stringify([file.name, kind]);
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(identity)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return `file.${hash.toString(16)}.${file.size}.${file.lastModified}`;
}

/**
 * Byte bucket: a persistent copy of source bytes, readable by a worker
 * through a `FileSystemSyncAccessHandle`.
 *
 * Why cache source bytes when the consumer already caches its index?
 * Re-opening a known file still produces a fresh `Blob`, backed either by
 * the original filesystem entry (drag-drop) or a network response (the
 * VSCode extension) — the latter would re-download. Persistent storage
 * gives the network case a 1-RTT skip on every reload and lets a worker
 * read straight into WASM linear memory.
 *
 * Opt-in on purpose: auto-promoting every file the user opens would
 * saturate the origin's quota on a large trajectory.
 */
export const OpfsBlobCache = {
  async has(fingerprint: string): Promise<boolean> {
    return (await getFileIfExists("blob", safeKey(fingerprint))) !== null;
  },

  async set(fingerprint: string, blob: Blob): Promise<void> {
    const filename = safeKey(fingerprint);
    return withBlobLock(filename, async () => {
      const dir = await getOpfsBucket("blob");
      if (!dir) {
        throw new Error("OpfsBlobCache: OPFS unavailable");
      }
      const handle = await dir.getFileHandle(filename, { create: true });
      // For an empty replacement, reserve the marker while the old bytes
      // are still intact. For a new empty blob, publish only after close.
      const replacingBytes =
        blob.size === 0 && (await handle.getFile()).size > 0;
      if (replacingBytes) {
        await dir.getFileHandle(emptyBlobMarker(filename), { create: true });
      }
      const writable = await handle.createWritable();
      try {
        // `FileSystemWritableFileStream` supports `pipeTo`, which overlaps
        // reads from the Blob with writes to OPFS for ~2× throughput on
        // multi-GB blobs versus a serial loop.
        await blob.stream().pipeTo(writable);
      } catch (err) {
        try {
          await writable.abort();
        } catch {
          // best-effort
        }
        throw err;
      }
      if (blob.size === 0 && !replacingBytes) {
        await dir.getFileHandle(emptyBlobMarker(filename), { create: true });
      }
    });
  },

  evict(fingerprint: string): Promise<void> {
    return removeEntryIfExists("blob", safeKey(fingerprint));
  },

  /**
   * Worker side: open a cached file as a `FileSystemSyncAccessHandle`.
   * `null` on cache miss or where sync access is unavailable.
   */
  async openSync(
    fingerprint: string,
  ): Promise<FileSystemSyncAccessHandle | null> {
    const handle = await getFileIfExists("blob", safeKey(fingerprint));
    if (!handle) return null;
    const sync = handle as unknown as {
      createSyncAccessHandle?: () => Promise<FileSystemSyncAccessHandle>;
    };
    if (!sync.createSyncAccessHandle) return null;
    return await sync.createSyncAccessHandle();
  },
};

function describeErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
