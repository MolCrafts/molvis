/**
 * Sources a project saved by reference: read again on load — a URL by
 * fetching it, a host path through the host's reader —
 * before the scene is touched, then parsed by the same readers a load uses.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { describeFormat } from "../io/formats";
import { readMrecFrameSection } from "../io/mrec_stream";
import { loadBinaryTrajectory, loadTextTrajectory } from "../io/reader";
import {
  collectMrecDirectory,
  loadMrecInput,
  type MrecDirectorySource,
  type MrecStoreInput,
} from "../io/zarr";
import {
  type DataSource,
  FileDataSource,
  MemoryDataSource,
  SOURCE_REFERENCE_KINDS,
  type SourceReference,
} from "../pipeline/data_source";
import type { Trajectory } from "../system/trajectory";
import type { ProjectDataSourcePayload, ProjectPipelineEntry } from "./types";

/** A referenced source's content: file bytes, or an mrec store directory. */
export type SourceContent = Uint8Array | MrecDirectorySource;

/**
 * Read a reference the stage cannot read itself: a host `path`.
 * Throw when it cannot be read; the message is shown to the user.
 */
export type SourceReader = (
  reference: SourceReference,
) => Promise<SourceContent>;

/** Whether `entry` is loaded from its reference rather than its frames. */
export function readsReference(payload: ProjectDataSourcePayload): boolean {
  return payload.reference !== undefined && payload.frames.length === 0;
}

/**
 * The content of every source `entries` saved by reference only, each
 * location read once. Throws naming every source that could not be read.
 */
export async function readReferencedSources(
  entries: readonly ProjectPipelineEntry[],
  readSource: SourceReader | undefined,
): Promise<Map<string, SourceContent>> {
  const wanted = new Map<string, SourceReference>();
  for (const { dataSource } of entries) {
    if (dataSource?.reference && readsReference(dataSource)) {
      wanted.set(locationKey(dataSource.reference), dataSource.reference);
    }
  }
  const read = new Map<string, SourceContent>();
  const failures: string[] = [];
  await Promise.all(
    [...wanted].map(async ([key, reference]) => {
      try {
        read.set(key, await readReference(reference, readSource));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failures.push(`${reference.location} (${reference.kind}): ${reason}`);
      }
    }),
  );
  if (failures.length > 0) {
    throw new Error(
      `project: cannot read ${failures.length} source(s) it refers to — ${failures.sort().join("; ")}`,
    );
  }
  return read;
}

export function contentFor(
  read: ReadonlyMap<string, SourceContent>,
  reference: SourceReference,
): SourceContent {
  const content = read.get(locationKey(reference));
  if (content === undefined) {
    throw new Error(`project: ${reference.location} was not read`);
  }
  return content;
}

/** The source `payload` describes, built from its reference's content. */
export async function sourceFromReference(
  payload: ProjectDataSourcePayload,
  reference: SourceReference,
  content: SourceContent,
): Promise<DataSource> {
  const options = {
    filename: payload.filename,
    sourceType: "file" as const,
    contributedBlocks: payload.contributedBlocks,
    reference,
  };
  if (reference.format === "mrec") {
    const input = await mrecInput(content);
    if (reference.section === "frame") {
      const frame = await readMrecFrameSection(input);
      if (!frame) {
        throw new Error(`project: ${reference.location} has no frame section`);
      }
      return new MemoryDataSource(frame, options);
    }
    return new FileDataSource((await loadMrecInput(input)).trajectory, options);
  }
  if (!(content instanceof Uint8Array)) {
    throw new Error(
      `project: ${reference.location} is a directory, not a ${reference.format} file`,
    );
  }
  const trajectory = readTrajectory(
    content,
    payload.filename,
    reference.format,
  );
  if (payload.typeName === "MemoryDataSource" && trajectory.length === 1) {
    return new MemoryDataSource(firstFrame(trajectory), options);
  }
  return new FileDataSource(trajectory, options);
}

/** `raw` as a reference; throws naming the first thing wrong. */
export function checkReference(raw: unknown, where: string): SourceReference {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${where} must be an object`);
  }
  const { kind, location, format, section } = raw as Record<string, unknown>;
  if (!SOURCE_REFERENCE_KINDS.includes(kind as SourceReference["kind"])) {
    throw new Error(
      `${where}.kind must be one of ${SOURCE_REFERENCE_KINDS.join(", ")}`,
    );
  }
  if (typeof location !== "string" || location === "") {
    throw new Error(`${where}.location must be a non-empty string`);
  }
  if (typeof format !== "string" || format === "") {
    throw new Error(`${where}.format must be a non-empty string`);
  }
  if (
    section !== undefined &&
    section !== "frame" &&
    section !== "trajectory"
  ) {
    throw new Error(`${where}.section must be "frame" or "trajectory"`);
  }
  return {
    kind: kind as SourceReference["kind"],
    location,
    format,
    ...(section === undefined ? {} : { section }),
  };
}

function locationKey(reference: SourceReference): string {
  return `${reference.kind}:${reference.location}`;
}

async function readReference(
  reference: SourceReference,
  readSource: SourceReader | undefined,
): Promise<SourceContent> {
  if (reference.kind === "url") {
    const response = await fetch(reference.location);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    return new Uint8Array(await response.arrayBuffer());
  }
  if (!readSource) throw new Error("this host cannot read files by path");
  return readSource(reference);
}

async function mrecInput(content: SourceContent): Promise<MrecStoreInput> {
  return content instanceof Uint8Array
    ? { kind: "zip", blob: new Blob([content as BlobPart]) }
    : { kind: "files", files: await collectMrecDirectory(content) };
}

function readTrajectory(
  bytes: Uint8Array,
  filename: string,
  format: string,
): Trajectory {
  const bundle =
    describeFormat(format).payload === "binary"
      ? loadBinaryTrajectory(bytes, filename, format)
      : loadTextTrajectory(new TextDecoder().decode(bytes), filename, format);
  return bundle.trajectory;
}

function firstFrame(trajectory: Trajectory): Frame {
  const frame = trajectory.get(0);
  if (!frame) throw new Error("project: the referenced file has no frame");
  return frame;
}
