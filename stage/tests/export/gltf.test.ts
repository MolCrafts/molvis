import {
  Color3,
  NullEngine,
  Scene,
  Vector3,
  VertexData,
} from "@babylonjs/core";
import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { computeBondMIDisplacements } from "../../src/artist";
import { buildAtomColorOnly } from "../../src/artist/atom_buffer";
import {
  type BondBufferOptions,
  buildBondBuffers,
} from "../../src/artist/bond_buffer";
import { BALL_AND_TUBE, SKELETAL } from "../../src/artist/representation";
import { StyleManager } from "../../src/artist/style_manager";
import { exportFrameToGLB } from "../../src/export/gltf";

/** A minimal C–O frame with one bond. */
function makeFrame(x = [0, 1.2], order = 1): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array(x));
  atoms.set("y", new Float64Array([0, 0]));
  atoms.set("z", new Float64Array([0, 0]));
  atoms.set("element", ["C", "O"]);
  frame.set("atoms", atoms);
  const bonds = new Block();
  bonds.set("atomi", toDomainUint([0]));
  bonds.set("atomj", toDomainUint([1]));
  bonds.set("bond_type", toDomainUint([order]));
  bonds.set("bond_number", toDomainUint([order]));
  frame.set("bonds", bonds);
  return frame;
}

const sphereSegments = 8;
const bondTessellation = 6;

/** Read the actual cap centres and material of each half-stick in the GLB. */
function cylinders(bytes: Uint8Array, expectedSpheres: number) {
  const jsonLen = new DataView(bytes.buffer, bytes.byteOffset).getUint32(
    12,
    true,
  );
  const gltf = JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)),
  );
  const binary = bytes.byteOffset + 28 + jsonLen;
  const result = [];
  const sphere =
    VertexData.CreateSphere({ segments: sphereSegments }).positions!.length / 3;
  // Two side rings followed by the two caps, each starting at its centre.
  const sides = 2 * (bondTessellation + 1);
  const cap = bondTessellation + 2;
  const cylinder = sides + 2 * cap;
  let sphereCount = 0;
  const roots = gltf.scenes[gltf.scene].nodes;
  expect(roots).toHaveLength(gltf.meshes.length);
  for (const root of roots) {
    const node = gltf.nodes[root];
    const mesh = gltf.meshes[node.mesh];
    const translation = Vector3.FromArray(node.translation ?? [0, 0, 0]);
    for (const { attributes, material } of mesh.primitives) {
      const acc = gltf.accessors[attributes.POSITION];
      const view = gltf.bufferViews[acc.bufferView];
      const start = binary + (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
      const positions = new Float32Array(bytes.buffer, start, 3 * acc.count);
      const point = (i: number) => {
        const v = Vector3.FromArray(positions, 3 * i);
        v.addInPlace(translation); // Mesh-local position → glTF world position.
        v.x *= -1; // Undo Babylon's handedness conversion to glTF.
        return v;
      };
      const color =
        gltf.materials[material].pbrMetallicRoughness.baseColorFactor;
      // Spheres precede cylinders in each colour group. These small fixtures
      // have fewer cylinder vertices than one sphere per group.
      const spheres = Math.floor(acc.count / sphere);
      sphereCount += spheres;
      expect((acc.count % sphere) % cylinder).toBe(0);
      for (let i = spheres * sphere; i < acc.count; i += cylinder) {
        const from = point(i + sides);
        const to = point(i + sides + cap);
        result.push({
          from,
          to,
          radius: Vector3.Distance(from, point(i)),
          color,
        });
      }
    }
  }
  expect(sphereCount).toBe(expectedSpheres);
  return result;
}

async function expectBonds(
  frame: Frame,
  visibleSticks: number,
  configure: (style: StyleManager) => void,
  expected: BondBufferOptions = {},
  visibleSpheres = 2,
) {
  const engine = new NullEngine();
  try {
    const styleManager = new StyleManager(new Scene(engine));
    configure(styleManager);
    const atoms = frame.get("atoms")!;
    const bonds = frame.get("bonds")!;
    const style = styleManager.getBondStyle(1);
    const color = Color3.FromHexString(style.color).toLinearSpace();
    const live = buildBondBuffers(
      bonds,
      atoms,
      buildAtomColorOnly(atoms, styleManager),
      {
        radius: style.radius,
        bondColor: [color.r, color.g, color.b, 1],
        miDisplacements: computeBondMIDisplacements(frame, atoms, bonds),
        ...expected,
      },
    )!;
    const bytes = await exportFrameToGLB(frame, engine, {
      styleManager,
      sphereSegments,
      bondTessellation,
    });
    const halves = cylinders(bytes, visibleSpheres);
    expect(halves).toHaveLength(2 * visibleSticks);
    const d0 = live.buffers.get("instanceData0")!;
    const d1 = live.buffers.get("instanceData1")!;
    for (let o = 0; o < d0.length; o += 4) {
      if (!d1[o + 3] || !live.buffers.get("instanceColor0")![o + 3]) continue;
      const mid = Vector3.FromArray(d0, o);
      const half = Vector3.FromArray(d1, o).scale(d1[o + 3] / 2);
      for (const [side, from, to] of [
        [0, mid.subtract(half), mid],
        [1, mid, mid.add(half)],
      ] as const) {
        const i = halves.findIndex(
          (h) =>
            Vector3.Distance(h.from, from) <= 1e-5 &&
            Vector3.Distance(h.to, to) <= 1e-5,
        );
        expect(i).toBeGreaterThanOrEqual(0);
        const [h] = halves.splice(i, 1);
        expect(Math.abs(h.radius - d0[o + 3])).toBeLessThanOrEqual(1e-5);
        const colors = live.buffers.get(`instanceColor${side}`)!;
        for (let c = 0; c < 3; c++)
          expect(Math.abs(h.color[c] - colors[o + c])).toBeLessThanOrEqual(
            5e-4,
          );
      }
    }
    expect(halves).toHaveLength(0);
  } finally {
    engine.dispose();
  }
}

describe("exportFrameToGLB", () => {
  it("serializes a frame to a valid, matte, per-element binary glTF", async () => {
    const engine = new NullEngine();
    try {
      const bytes = await exportFrameToGLB(makeFrame(), engine);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

      // GLB container: magic "glTF", version 2, self-consistent length.
      expect(dv.getUint32(0, true)).toBe(0x46546c67);
      expect(dv.getUint32(4, true)).toBe(2);
      expect(dv.getUint32(8, true)).toBe(bytes.byteLength);

      // JSON chunk (after the 12-byte header + 8-byte chunk header).
      const jsonLen = dv.getUint32(12, true);
      const json = JSON.parse(
        new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)),
      );

      // C and O give two colour groups → two matte, opaque materials.
      expect(json.materials).toHaveLength(2);
      for (const m of json.materials) {
        expect(m.pbrMetallicRoughness.metallicFactor).toBe(0);
        expect(m.pbrMetallicRoughness.roughnessFactor).toBeGreaterThan(0.5);
      }
      expect(json.meshes).toHaveLength(2);
    } finally {
      engine.dispose();
    }
  });

  it("places both short images with reversed endpoint colours across a periodic face", async () => {
    const frame = makeFrame([0.1, 9.9]);
    frame.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array(3),
      [true, true, true],
    );
    await expectBonds(frame, 2, (s) => s.setElementColors({ C: "#459AC0" }));
  });

  it.each([10, 200, 300])(
    "preserves endpoint precision across the far face of a %i Å cell",
    async (size) => {
      const frame = makeFrame([0.77, size - 0.77]);
      frame.box = new Box(
        Cell.lengths(new Float64Array([size, size, size])),
        new Float64Array(3),
        [true, true, true],
      );
      await expectBonds(frame, 2, (s) => s.setBondColorMode("split"));
    },
  );

  it.each([0, 200, -200, 300, -300])(
    "preserves endpoint precision for a nonperiodic bond centred at x = %i Å",
    async (x) => {
      const frame = makeFrame([x - 0.77, x + 0.77]);
      await expectBonds(frame, 1, (s) => s.setBondColorMode("split"));
    },
  );

  it("keeps the full separation on a nonperiodic axis and skips the spare slot", async () => {
    const frame = makeFrame([0.1, 9.9]);
    frame.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array(3),
      [false, true, true],
    );
    await expectBonds(frame, 1, (s) => s.setRepresentation(BALL_AND_TUBE));
  });

  it("places both strokes of a double bond at each tilted cell image", async () => {
    // Subtracting lattice vector (10, 5, 0) leaves a nearly downward bond.
    const frame = makeFrame([0.1, 10.09], 2);
    frame.get("atoms")!.set("y", new Float64Array([1, 5]));
    frame.get("atoms")!.set("z", new Float64Array([0, 0.01]));
    frame.box = new Box(
      Cell.matrix(new Float64Array([10, 0, 0, 5, 9, 0, 0, 0, 10])),
      new Float64Array(3),
      [true, true, true],
    );
    await expectBonds(frame, 4, (s) => s.setBondRadiusScale(0.5));
  });

  it("uses one stroke and the fixed theme colour when requested", async () => {
    await expectBonds(
      makeFrame([0, 1.2], 2),
      1,
      (s) => {
        s.setRepresentation(BALL_AND_TUBE);
        s.setBondColorMode("theme");
      },
      { orderMode: "single", colorMode: "theme" },
    );
  });

  it("lets per-atom property colours override fixed bond colour", async () => {
    const frame = makeFrame();
    const atoms = frame.get("atoms")!;
    atoms.set("__color_r", new Float64Array([0.1, 0.4]));
    atoms.set("__color_g", new Float64Array([0.2, 0.5]));
    atoms.set("__color_b", new Float64Array([0.3, 0.6]));
    await expectBonds(frame, 1, (s) => s.setBondColorMode("theme"));
  });

  it("omits hidden bonds even at positive radius", async () => {
    await expectBonds(makeFrame(), 0, (s) => s.setShowBonds(false), {
      visibleBond: () => false,
    });
  });

  it("hides skeletal C–H and keeps C–O colours after atom compaction", async () => {
    const frame = new Frame();
    const atoms = new Block();
    // Two origin sentinels leave frame rows 2–4 in atom slots 0–2.
    atoms.set("element", ["H", "H", "C", "O", "H"]);
    atoms.set("x", new Float64Array([0, 0, 2, 3.2, 1]));
    atoms.set("y", new Float64Array(5));
    atoms.set("z", new Float64Array(5));
    frame.set("atoms", atoms);
    const bonds = new Block();
    bonds.set("atomi", toDomainUint([2, 2]));
    bonds.set("atomj", toDomainUint([3, 4]));
    frame.set("bonds", bonds);
    await expectBonds(
      frame,
      1,
      (s) => s.setRepresentation(SKELETAL),
      { visibleBond: (index) => index === 0 },
      0,
    );
  });

  it("throws when the frame has no atoms", async () => {
    const engine = new NullEngine();
    try {
      await expect(exportFrameToGLB(new Frame(), engine)).rejects.toThrow(
        /no atoms/,
      );
      const empty = new Frame();
      empty.set("atoms", new Block());
      await expect(exportFrameToGLB(empty, engine)).rejects.toThrow(/no atoms/);
    } finally {
      engine.dispose();
    }
  });
});
