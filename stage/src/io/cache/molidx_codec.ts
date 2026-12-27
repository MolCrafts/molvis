/**
 * `.molidx` binary codec — compact serialization of MolRS
 * `FrameOffset[]` (byteOffset + byteLen, bytes) for OPFS.
 *
 * This is a cache of an already-built frame table, not a trajectory
 * format and not part of MolRS.
 *
 * Layout (this is the only version; older sidecars are a miss):
 *
 *   magic            u32   "MIDX"
 *   version          u32   {@link MOLIDX_VERSION}
 *   formatId         u32
 *   flags            u32   bit 0 = complete
 *   nframes          u32
 *   fileSize         u64   source length in bytes
 *   indexerVersion   u32   {@link STAGE_INDEXER_VERSION}
 *   entries          nframes × { byteOffset: u64, byteLen: u32 }
 *
 * Unknown `version` / bad magic / truncate / unknown formatId → `null`.
 */

import type { StreamFormat } from "../../transport/trajectory_worker/protocol";

/** Stage-side indexer generation. Bump when resume-incompatible. */
export const STAGE_INDEXER_VERSION = 1;

/** Version `encodeMolidx` writes. */
export const MOLIDX_VERSION = 3;

export interface FrameIndexLike {
  byteOffset: number;
  byteLen: number;
}

/** One sidecar record. `fileSize` and entry offsets are **bytes**. */
export interface CachedIndex {
  format: StreamFormat;
  fileSize: number;
  indexerVersion: number;
  complete: boolean;
  entries: FrameIndexLike[];
}

export type MolidxUse =
  | { action: "miss" }
  | { action: "hit"; index: CachedIndex }
  | { action: "resume"; index: CachedIndex; scannedBytes: number };

const MAGIC = 0x5849444d;
const HEADER_BYTES = 4 + 4 + 4 + 4 + 4 + 8 + 4;
const ENTRY_BYTES = 8 + 4;
const FLAG_COMPLETE = 1;

const FORMAT_TO_ID: Record<StreamFormat, number> = {
  "lammps-dump": 1,
  xyz: 2,
  pdb: 3,
  lammps: 4,
  sdf: 5,
  dcd: 6,
  xtc: 7,
  trr: 8,
};

const ID_TO_FORMAT: Record<number, StreamFormat> = (() => {
  const out: Record<number, StreamFormat> = {};
  for (const [k, v] of Object.entries(FORMAT_TO_ID)) out[v] = k as StreamFormat;
  return out;
})();

/**
 * Encode a frame table.
 *
 * @param rec - Frame table. Offsets and `fileSize` are bytes.
 * @returns Little-endian ArrayBuffer ready for OPFS.
 */
export function encodeMolidx(rec: CachedIndex): ArrayBuffer {
  const formatId = FORMAT_TO_ID[rec.format];
  if (formatId === undefined) {
    throw new Error(`molidx encode: unknown format '${rec.format}'`);
  }
  const buf = new ArrayBuffer(HEADER_BYTES + rec.entries.length * ENTRY_BYTES);
  const dv = new DataView(buf);
  let p = 0;
  dv.setUint32(p, MAGIC, true);
  p += 4;
  dv.setUint32(p, MOLIDX_VERSION, true);
  p += 4;
  dv.setUint32(p, formatId, true);
  p += 4;
  dv.setUint32(p, rec.complete ? FLAG_COMPLETE : 0, true);
  p += 4;
  dv.setUint32(p, rec.entries.length, true);
  p += 4;
  dv.setBigUint64(p, BigInt(rec.fileSize), true);
  p += 8;
  dv.setUint32(p, rec.indexerVersion, true);
  p += 4;
  for (const e of rec.entries) {
    dv.setBigUint64(p, BigInt(e.byteOffset), true);
    p += 8;
    dv.setUint32(p, e.byteLen, true);
    p += 4;
  }
  return buf;
}

/**
 * Decode a `.molidx` buffer. Only the current layout is accepted —
 * older sidecars are a miss and the caller re-indexes.
 */
export function decodeMolidx(buf: ArrayBuffer): CachedIndex | null {
  if (buf.byteLength < 8) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== MAGIC) return null;
  const version = dv.getUint32(4, true);
  if (version !== MOLIDX_VERSION) return null;
  return decodeBody(dv, buf.byteLength);
}

function decodeEntries(
  dv: DataView,
  start: number,
  nframes: number,
): FrameIndexLike[] {
  const entries: FrameIndexLike[] = new Array(nframes);
  let p = start;
  for (let i = 0; i < nframes; i++) {
    const byteOffset = Number(dv.getBigUint64(p, true));
    p += 8;
    const byteLen = dv.getUint32(p, true);
    p += 4;
    entries[i] = { byteOffset, byteLen };
  }
  return entries;
}

function decodeBody(dv: DataView, byteLength: number): CachedIndex | null {
  if (byteLength < HEADER_BYTES) return null;
  let p = 8;
  const formatId = dv.getUint32(p, true);
  p += 4;
  const flags = dv.getUint32(p, true);
  p += 4;
  const nframes = dv.getUint32(p, true);
  p += 4;
  const fileSize = Number(dv.getBigUint64(p, true));
  p += 8;
  const indexerVersion = dv.getUint32(p, true);
  p += 4;
  if (byteLength !== HEADER_BYTES + nframes * ENTRY_BYTES) return null;
  const format = ID_TO_FORMAT[formatId];
  if (!format) return null;
  const entries = decodeEntries(dv, p, nframes);
  return {
    format,
    fileSize,
    indexerVersion,
    complete: (flags & FLAG_COMPLETE) !== 0,
    entries,
  };
}

/**
 * Decide whether a decoded sidecar can skip, resume, or must miss.
 *
 * Incomplete tables never `hit`. Resume `scannedBytes` is the end of
 * the last complete `FramePos` (bytes). `scannedBytes >= fileSize` on
 * an incomplete table is `miss`.
 */
export function decideMolidxUse(
  cached: CachedIndex | null,
  fileSize: number,
  format: StreamFormat,
): MolidxUse {
  if (!cached) return { action: "miss" };
  if (cached.format !== format) return { action: "miss" };
  if (cached.fileSize !== fileSize) return { action: "miss" };
  if (cached.indexerVersion !== STAGE_INDEXER_VERSION)
    return { action: "miss" };
  if (!cached.complete) {
    const last = cached.entries[cached.entries.length - 1];
    if (!last) return { action: "miss" };
    const scannedBytes = last.byteOffset + last.byteLen;
    if (scannedBytes >= fileSize) return { action: "miss" };
    return { action: "resume", index: cached, scannedBytes };
  }
  return { action: "hit", index: cached };
}
