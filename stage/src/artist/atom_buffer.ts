import { Color3 } from "@babylonjs/core";
import { AtomSpecies } from "@molcrafts/molvis-core";
import { type Block, unplacedAtoms } from "@molcrafts/molvis-core/molrs";
import { readAtomTypeKeys } from "../atom_type";
import {
  COLOR_OVERRIDE_B,
  COLOR_OVERRIDE_G,
  COLOR_OVERRIDE_R,
} from "../color_override_keys";
import type { ComputeJob } from "../compute/protocol";
import { getComputeRuntime } from "../compute/runtime";
import { viewAtomCoords } from "../io/atom_coords";
import { isMetalElement } from "../system/elements";
import {
  type AtomInstanceInput,
  type AtomInstanceOutput,
  fillAtomInstances,
} from "./atom_instances";
import { CHUNK_INSTANCES } from "./impostor_chunks";
import { buildCategoricalColorLookup, type LinearRGB } from "./palette";
import type { RepresentationStyle } from "./representation";
import type { StyleManager } from "./style_manager";

export interface AtomBufferOptions {
  radii?: number[];
  /**
   * Scalar multiplier applied to the resolved radius. Lets callers
   * scale the whole atom layer (e.g. `DrawAtomModifier.radiusScale`)
   * without having to build a per-atom `radii` array. Per-atom `radii`
   * still wins when both are supplied.
   */
  radiusScale?: number;
  visible?: boolean[];
  /** The representation to draw; the style manager's global one if omitted. */
  representation?: RepresentationStyle;
}

interface CachedAtomStyle {
  r: number;
  g: number;
  b: number;
  a: number;
  radius: number;
}

/** Atom instance buffers ready for `SceneIndex.registerAtomFrame`. */
export interface AtomBufferBuild {
  buffers: Map<string, Float32Array>;
  /** Render instance → original atom row when unplaced atoms were dropped
   *  or a chunked layer orders its instances in space. */
  instanceMap?: Uint32Array;
}

/**
 * Frames at least this large fill their instance buffers on the compute
 * worker; smaller ones are cheaper to fill than to post.
 */
export const ATOM_WORKER_THRESHOLD = 100_000;

/**
 * Build GPU buffers for all atoms in a frame block, in this thread.
 * Pure computation — no BabylonJS mesh interaction.
 *
 * When the color-override columns are present (injected by a color modifier;
 * see `../color_override_keys`), uses them instead of element/type colors.
 * Radius is always resolved from the style system.
 */
export function buildAtomBuffers(
  atomsBlock: Block,
  styleManager: StyleManager,
  options?: AtomBufferOptions,
): AtomBufferBuild {
  return toBuild(
    fillAtomInstances(atomInstanceInput(atomsBlock, styleManager, options)),
  );
}

/**
 * {@link buildAtomBuffers}, with frames of `threshold` atoms or more filled
 * on the compute worker: this thread only resolves one style per species and
 * copies the coordinates out of WASM memory; the worker fills the buffers and
 * hands them back by transfer.
 */
export async function buildAtomInstances(
  atomsBlock: Block,
  styleManager: StyleManager,
  options?: AtomBufferOptions,
  threshold = ATOM_WORKER_THRESHOLD,
): Promise<AtomBufferBuild> {
  const input = atomInstanceInput(atomsBlock, styleManager, options);
  if (input.x.length < threshold) return toBuild(fillAtomInstances(input));
  // The input owns every array it holds (see atomInstanceInput), so the
  // coordinates move to the worker instead of being copied again.
  const ticket = getComputeRuntime().submit(
    { kind: "atom-instances", payload: input } satisfies ComputeJob,
    {
      cancelMode: "reject",
      transfer: [input.x.buffer, input.y.buffer, input.z.buffer],
    },
  );
  const reply = await ticket.result;
  if (reply.kind !== "atom-instances") {
    throw new Error(`Unexpected compute result kind: ${reply.kind}`);
  }
  return toBuild(reply.result);
}

function toBuild(out: AtomInstanceOutput): AtomBufferBuild {
  return {
    buffers: new Map([
      ["instanceData", out.instanceData],
      ["instanceColor", out.instanceColor],
      ["instanceStyle", out.instanceStyle],
    ]),
    instanceMap: out.instanceMap,
  };
}

/**
 * The plain columns {@link fillAtomInstances} reads: coordinates, a species
 * index per atom, and each species' style resolved once.
 */
function atomInstanceInput(
  atomsBlock: Block,
  styleManager: StyleManager,
  options?: AtomBufferOptions,
): AtomInstanceInput {
  const atomCount = atomsBlock.nRows;
  const view = viewAtomCoords(atomsBlock);
  if (!view) throw new Error("No coordinates column");
  // Copied before any other WASM call: one that grows WASM memory (reading
  // species, or unplacedAtoms copying x in) detaches every view taken
  // before it. The copies are also what a worker build transfers.
  const coords = { x: view.x.slice(), y: view.y.slice(), z: view.z.slice() };

  // Canonical: `element` is String. Secondary: `type` / `type_id` via
  // {@link readAtomTypeKeys} (LAMMPS data/dump write the ordinal as
  // `type_id`). These are the only two sources the renderer reads.
  const species = new AtomSpecies(atomsBlock);
  const elementsColumn = species.has() ? species.symbols() : undefined;
  const typesColumn = elementsColumn ? undefined : readAtomTypeKeys(atomsBlock);
  const typeColorLookup =
    !elementsColumn && typesColumn
      ? buildCategoricalColorLookup(
          typesColumn.map((type) => type ?? "UNK"),
          { strategy: styleManager.getCategoricalStrategy() },
        )
      : null;
  const representation =
    options?.representation ?? styleManager.getRepresentation();

  const styleCache = new Map<string, CachedAtomStyle>();
  const rows = new Map<CachedAtomStyle, number>();
  const table: number[] = [];
  const speciesOf = new Uint32Array(atomCount);
  for (let i = 0; i < atomCount; i++) {
    const style = resolveAtomStyle(
      i,
      elementsColumn,
      typesColumn,
      typeColorLookup,
      styleManager,
      styleCache,
      representation,
    );
    let row = rows.get(style);
    if (row === undefined) {
      row = rows.size;
      rows.set(style, row);
      const shown =
        representation.atomVisibility === "all" ||
        representation.atomVisibility === "tube-joints" ||
        representation.atomVisibility === "metal-tube-joints" ||
        (representation.atomVisibility === "metals" &&
          elementsColumn !== undefined &&
          isMetalElement(elementsColumn[i]));
      table.push(
        style.r,
        style.g,
        style.b,
        style.a,
        style.radius,
        shown ? 1 : 0,
      );
    }
    speciesOf[i] = row;
  }

  const overrideR = copyColumn(atomsBlock, COLOR_OVERRIDE_R);
  const overrideG = copyColumn(atomsBlock, COLOR_OVERRIDE_G);
  const overrideB = copyColumn(atomsBlock, COLOR_OVERRIDE_B);
  // Judged on every build: a frame's coordinates may be rewritten in place.
  const unplaced = unplacedAtoms(coords.x, coords.y, coords.z);
  const radii = options?.radii;
  const visible = options?.visible;
  return {
    x: coords.x,
    y: coords.y,
    z: coords.z,
    species: speciesOf,
    table: Float64Array.from(table),
    radiusScale: options?.radiusScale ?? 1.0,
    skeletal: representation.labels === "skeletal",
    radii: radii
      ? Float64Array.from(
          { length: atomCount },
          (_, i) => radii[i] ?? Number.NaN,
        )
      : undefined,
    visible: visible
      ? Uint8Array.from({ length: atomCount }, (_, i) => (visible[i] ? 1 : 0))
      : undefined,
    overrides:
      overrideR && overrideG && overrideB
        ? { r: overrideR, g: overrideG, b: overrideB }
        : undefined,
    unplaced: unplaced.includes(1) ? Uint8Array.from(unplaced) : undefined,
    // A layer drawn in chunks culls them only if they are compact in space.
    spatialOrder: atomCount > CHUNK_INSTANCES,
  };
}

/** An owned copy of a column: a view would detach when WASM memory grows. */
function copyColumn(block: Block, key: string): Float64Array | undefined {
  return block.has(key) ? (block.copy(key) as Float64Array) : undefined;
}

/**
 * Build only the per-atom RGBA color buffer. Used by the bond
 * draw path when the atom layer hasn't been registered yet
 * (e.g. user disabled `DrawAtomModifier` but kept `DrawBondModifier`),
 * so the bond bicolor pass still has a per-atom color source without
 * paying the instanceData / style allocations.
 */
/**
 * In-place position refresh for the frame + edit atom segments.
 *
 * Only `instanceData` (xyz, radius) is rewritten and uploaded — the sphere
 * centre is all that moves between frames — so the per-frame upload is 4
 * floats per atom into the persistent GPU buffer.
 */
export function refreshAtomPositions(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  z: ArrayLike<number>,
  atomState: {
    getTotalCount(): number;
    /** Atom row drawn in a render slot (differs from the slot once unplaced
     *  atoms are compacted out of the full build). */
    getIdByIndex(slot: number): number | undefined;
    uploadBuffer(name: string): void;
    buffers: Map<string, { data: Float32Array }>;
  },
): void {
  const dataDesc = atomState.buffers.get("instanceData");
  if (!dataDesc) return;
  const total = atomState.getTotalCount();
  const rows = x.length;
  const data = dataDesc.data;
  for (let slot = 0; slot < total; slot++) {
    const row = atomState.getIdByIndex(slot);
    if (row === undefined || row >= rows) continue;
    const o = slot * 4;
    data[o] = x[row];
    data[o + 1] = y[row];
    data[o + 2] = z[row];
  }
  atomState.uploadBuffer("instanceData");
}

export function buildAtomColorOnly(
  atomsBlock: Block,
  styleManager: StyleManager,
): Float32Array {
  const atomCount = atomsBlock.nRows;
  const elementsColumn = new AtomSpecies(atomsBlock).has()
    ? new AtomSpecies(atomsBlock).symbols()
    : undefined;
  const typesColumn = elementsColumn ? undefined : readAtomTypeKeys(atomsBlock);

  const overrideR = atomsBlock.has(COLOR_OVERRIDE_R)
    ? (atomsBlock.view(COLOR_OVERRIDE_R) as Float64Array)
    : undefined;
  const overrideG = atomsBlock.has(COLOR_OVERRIDE_G)
    ? (atomsBlock.view(COLOR_OVERRIDE_G) as Float64Array)
    : undefined;
  const overrideB = atomsBlock.has(COLOR_OVERRIDE_B)
    ? (atomsBlock.view(COLOR_OVERRIDE_B) as Float64Array)
    : undefined;
  const hasColorOverride = overrideR && overrideG && overrideB;

  const out = new Float32Array(atomCount * 4);
  const styleCache = new Map<string, CachedAtomStyle>();
  const typeColorLookup =
    !elementsColumn && typesColumn
      ? buildCategoricalColorLookup(
          typesColumn.map((t) => t ?? "UNK"),
          { strategy: styleManager.getCategoricalStrategy() },
        )
      : null;

  for (let i = 0; i < atomCount; i++) {
    const style = resolveAtomStyle(
      i,
      elementsColumn,
      typesColumn,
      typeColorLookup,
      styleManager,
      styleCache,
    );
    const idx4 = i * 4;
    const useOverride = hasColorOverride && Number.isFinite(overrideR[i]);
    if (useOverride) {
      out[idx4] = overrideR[i];
      out[idx4 + 1] = overrideG[i];
      out[idx4 + 2] = overrideB[i];
    } else {
      out[idx4] = style.r;
      out[idx4 + 1] = style.g;
      out[idx4 + 2] = style.b;
    }
    out[idx4 + 3] = style.a;
  }
  return out;
}

function resolveAtomStyle(
  index: number,
  elementsColumn: string[] | undefined,
  typesColumn: string[] | undefined,
  typeColorLookup: Map<string, LinearRGB> | null,
  styleManager: StyleManager,
  cache: Map<string, CachedAtomStyle>,
  representation?: RepresentationStyle,
): CachedAtomStyle {
  if (elementsColumn) {
    const element = elementsColumn[index];
    let cached = cache.get(element);
    if (!cached) {
      const s = styleManager.getAtomStyle(element, representation);
      const c = Color3.FromHexString(s.color).toLinearSpace();
      cached = { r: c.r, g: c.g, b: c.b, a: s.alpha ?? 1.0, radius: s.radius };
      cache.set(element, cached);
    }
    return cached;
  }

  const type = typesColumn ? typesColumn[index] : "UNK";
  const key = `TYPE:${type}`;
  let cached = cache.get(key);
  if (!cached) {
    const s = styleManager.getTypeStyle(type, representation);
    const datasetColor = typeColorLookup?.get(type);
    const fallback = Color3.FromHexString(s.color).toLinearSpace();
    cached = {
      r: datasetColor?.[0] ?? fallback.r,
      g: datasetColor?.[1] ?? fallback.g,
      b: datasetColor?.[2] ?? fallback.b,
      a: s.alpha ?? 1.0,
      radius: s.radius,
    };
    cache.set(key, cached);
  }
  return cached;
}
