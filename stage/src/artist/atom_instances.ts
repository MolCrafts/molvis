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
  /**
   * Order slots along a Morton curve over the atoms' bounds, so any run of
   * slots is compact in space — what lets a layer drawn in chunks cull them.
   */
  readonly spatialOrder?: boolean;
}

export interface AtomInstanceOutput {
  readonly instanceData: Float32Array;
  readonly instanceColor: Float32Array;
  readonly instanceStyle: Float32Array;
  /** Render slot → atom row, when unplaced atoms were dropped or the slots
   *  follow {@link AtomInstanceInput.spatialOrder}. */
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
  const rows = keptRows(count, kept, unplaced);
  const order = input.spatialOrder ? mortonOrder(x, y, z, rows) : rows;
  const skeletal = input.skeletal ? 1 : 0;

  for (let slot = 0; slot < kept; slot++) {
    const i = order ? order[slot] : slot;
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
  }
  return {
    instanceData: data,
    instanceColor: color,
    instanceStyle: style,
    instanceMap: order,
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

/** The rows that get an instance, in row order; undefined when all do. */
function keptRows(
  count: number,
  kept: number,
  unplaced: Uint8Array | undefined,
): Uint32Array | undefined {
  if (!unplaced || kept === count) return undefined;
  const rows = new Uint32Array(kept);
  let slot = 0;
  for (let i = 0; i < count; i++) if (unplaced[i] !== 1) rows[slot++] = i;
  return rows;
}

/** Most Morton bits per axis: 2^21 cells. */
const MORTON_BITS = 7;

/**
 * `rows` (all rows when undefined) reordered by the Morton cell of each atom
 * in a grid over their bounds — a counting sort, so linear and stable — with
 * about eight atoms per cell.
 */
function mortonOrder(
  x: Float64Array,
  y: Float64Array,
  z: Float64Array,
  rows: Uint32Array | undefined,
): Uint32Array {
  const n = rows ? rows.length : x.length;
  const row = (k: number) => (rows ? rows[k] : k);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < n; k++) {
    const i = row(k);
    const p = [x[i], y[i], z[i]];
    for (let a = 0; a < 3; a++) {
      if (p[a] < lo[a]) lo[a] = p[a];
      if (p[a] > hi[a]) hi[a] = p[a];
    }
  }
  const bits = Math.max(
    1,
    Math.min(MORTON_BITS, Math.ceil(Math.log2(Math.cbrt(n / 8)))),
  );
  const cells = 1 << bits;
  const scale = lo.map((l, a) => (hi[a] > l ? cells / (hi[a] - l) : 0));
  const cellOf = (v: number, a: number) =>
    Math.min(cells - 1, Math.floor((v - lo[a]) * scale[a]));

  const codes = new Uint32Array(n);
  const counts = new Uint32Array((1 << (3 * bits)) + 1);
  for (let k = 0; k < n; k++) {
    const i = row(k);
    const code =
      spread(cellOf(x[i], 0)) |
      (spread(cellOf(y[i], 1)) << 1) |
      (spread(cellOf(z[i], 2)) << 2);
    codes[k] = code;
    counts[code + 1] += 1;
  }
  for (let c = 1; c < counts.length; c++) counts[c] += counts[c - 1];
  const order = new Uint32Array(n);
  for (let k = 0; k < n; k++) order[counts[codes[k]]++] = row(k);
  return order;
}

/** The bits of a cell index spread two apart, for interleaving three axes. */
function spread(v: number): number {
  let r = 0;
  for (let b = 0; b < MORTON_BITS; b++) r |= ((v >> b) & 1) << (3 * b);
  return r;
}

function countSet(flags: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < flags.length; i++) n += flags[i] === 1 ? 1 : 0;
  return n;
}
