/**
 * Atom instance buffers from plain columns — the one kernel both the main
 * thread and the compute worker run. No Babylon, no molrs, no StyleManager:
 * styles arrive resolved once per species, so filling is a tight loop over
 * typed arrays that can run anywhere and hand its buffers back by transfer.
 */

/** Floats per species in {@link AtomInstanceInput.table}. */
export const SPECIES_STRIDE = 6;

/**
 * Everything one atom layer's instances need. `table` holds, per species,
 * linear `r, g, b, a`, the radius, and whether the representation shows the
 * species (1) or leaves it to highlights and joints (0).
 */
export interface AtomInstanceInput {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Per atom: its species' row in `table`. */
  readonly species: Uint32Array;
  readonly table: Float64Array;
  readonly radiusScale: number;
  /** The representation draws skeletal labels (style slot 2). */
  readonly skeletal: boolean;
  /** Per-atom radius; NaN keeps the species radius. */
  readonly radii?: Float64Array;
  /** Per-atom 0/1; a 0 atom keeps its color at 0.2 alpha. */
  readonly visible?: Uint8Array;
  /** Per-atom linear color; a NaN red keeps the species color. */
  readonly overrides?: {
    readonly r: Float64Array;
    readonly g: Float64Array;
    readonly b: Float64Array;
  };
  /** Per-atom 1 for an atom with no position; it gets no instance. */
  readonly unplaced?: Uint8Array;
}

export interface AtomInstanceOutput {
  readonly instanceData: Float32Array;
  readonly instanceColor: Float32Array;
  readonly instanceStyle: Float32Array;
  /** Render slot → atom row, when unplaced atoms were dropped. */
  readonly instanceMap?: Uint32Array;
}

/** Fill the atom instance buffers: 4 floats each of data, color, style. */
export function fillAtomInstances(
  input: AtomInstanceInput,
): AtomInstanceOutput {
  const { x, y, z, species, table, radiusScale, radii, visible, overrides } =
    input;
  const unplaced = input.unplaced;
  const count = x.length;
  const kept = unplaced ? count - countSet(unplaced) : count;
  const data = new Float32Array(kept * 4);
  const color = new Float32Array(kept * 4);
  const style = new Float32Array(kept * 4);
  const map = kept < count ? new Uint32Array(kept) : undefined;
  const skeletal = input.skeletal ? 1 : 0;

  let slot = 0;
  for (let i = 0; i < count; i++) {
    if (unplaced?.[i] === 1) continue;
    const s = species[i] * SPECIES_STRIDE;
    const o = slot * 4;
    const radius = radii?.[i];
    data[o] = x[i];
    data[o + 1] = y[i];
    data[o + 2] = z[i];
    data[o + 3] =
      (radius === undefined || Number.isNaN(radius) ? table[s + 4] : radius) *
      radiusScale;

    const alpha = visible && visible[i] === 0 ? 0.2 : table[s + 3];
    const red = overrides?.r[i];
    if (overrides && red !== undefined && Number.isFinite(red)) {
      color[o] = red;
      color[o + 1] = overrides.g[i];
      color[o + 2] = overrides.b[i];
    } else {
      color[o] = table[s];
      color[o + 1] = table[s + 1];
      color[o + 2] = table[s + 2];
    }
    color[o + 3] = alpha;

    style[o] = table[s + 5];
    style[o + 2] = skeletal;
    if (map) map[slot] = i;
    slot += 1;
  }
  return {
    instanceData: data,
    instanceColor: color,
    instanceStyle: style,
    instanceMap: map,
  };
}

/** The buffers a worker hands back without copying. */
export function atomInstanceTransfer(out: AtomInstanceOutput): ArrayBuffer[] {
  const buffers = [out.instanceData, out.instanceColor, out.instanceStyle].map(
    (array) => array.buffer as ArrayBuffer,
  );
  if (out.instanceMap) buffers.push(out.instanceMap.buffer as ArrayBuffer);
  return buffers;
}

function countSet(flags: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < flags.length; i++) n += flags[i] === 1 ? 1 : 0;
  return n;
}
