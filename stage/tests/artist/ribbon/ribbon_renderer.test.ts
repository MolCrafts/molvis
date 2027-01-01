import {
  type AbstractMesh,
  NullEngine,
  Scene,
  VertexBuffer,
} from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { RibbonRenderer } from "../../../src/artist/ribbon/ribbon_renderer";
import {
  chainColor,
  DEFAULT_RIBBON_STYLE,
  spectrumColor,
} from "../../../src/artist/ribbon/ribbon_style";
import { loadTextTrajectory } from "../../../src/io/reader";
import { DrawRibbonModifier } from "../../../src/pipeline/draw_ribbon";
import { createDefaultContext } from "../../../src/pipeline/types";
import type { MolecularObject } from "../../../src/scene/molecular_object";

// Cα trace with a gap in A and an intact B. Optionally retain an isolated
// residue in the gap to check that it occupies a position in A's spectrum.
const first = `ATOM      1  CA  THR A   1      16.967  12.784   4.338  1.00 10.00           C
ATOM      2  CA  THR A   2      13.856  11.469   6.066  1.00 10.00           C`;
const isolated =
  "ATOM      3  CA  CYS A   4      10.646   8.991  11.408  1.00 10.00           C";
const rest = `ATOM      4  CA  SER A   6       8.673   5.314  15.279  1.00 10.00           C
ATOM      5  CA  ILE A   7       8.912   2.083  13.258  1.00 10.00           C
ATOM      6  CA  THR B   1      36.967  12.784   4.338  1.00 10.00           C
ATOM      7  CA  THR B   2      33.856  11.469   6.066  1.00 10.00           C
END`;

function endColors(mesh: AbstractMesh) {
  const colors = mesh.getVerticesData(VertexBuffer.ColorKind);
  if (!colors) throw new Error("Missing ribbon colors");
  return [colors.slice(0, 3), colors.slice(-4, -1)];
}

describe("RibbonRenderer.syncFromFrame", () => {
  it.each(["A__brk1", "A__brk12", "A__brk0"])(
    "preserves literal mmCIF chain %s alongside unbroken A",
    (id) => {
      const cif = `data_chains
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
ATOM 1 C CA SER A 1 0.0 0.0 0.0
ATOM 2 C CA SER A 2 3.8 0.0 0.0
ATOM 3 C CA SER ${id} 1 0.0 8.0 0.0
ATOM 4 C CA SER ${id} 2 3.8 8.0 0.0
`;
      const bundle = loadTextTrajectory(cif, "chains.cif");
      const engine = new NullEngine();
      try {
        const scene = new Scene(engine);
        const renderer = new RibbonRenderer(scene);
        const frame = bundle.trajectory.get(0);
        if (!frame) throw new Error("Missing protein frame");
        const chains = frame.get("atoms").copy("chain") as string[];
        expect([...chains]).toEqual(["A", "A", id, id]);
        const app = {
          artist: { drawRibbon: renderer.syncFromFrame.bind(renderer) },
        } as unknown as MolecularObject;
        new DrawRibbonModifier().apply(frame, createDefaultContext(frame, app));

        expect(scene.meshes.map((mesh) => mesh.metadata.chainId)).toEqual([
          "A",
          id,
        ]);
        expect(scene.meshes.map(endColors)).toEqual(
          [0, 1].map((index) => {
            const color = new Float32Array(chainColor(index));
            return [color, color];
          }),
        );
        renderer.syncFromFrame(frame, {
          ...DEFAULT_RIBBON_STYLE,
          colorMode: "spectrum",
        });
        const ramp = [0, 1].map((t) => new Float32Array(spectrumColor(t)));
        expect(scene.meshes.map(endColors)).toEqual([ramp, ramp]);
      } finally {
        engine.dispose();
        bundle.dispose();
      }
    },
  );

  it.each([false, true])(
    "keeps chain colors, picks and spectrum across a gap (isolated residue: %s)",
    (includeIsolated) => {
      const pdb = (
        includeIsolated ? [first, isolated, rest] : [first, rest]
      ).join("\n");
      const bundle = loadTextTrajectory(pdb, "gap.pdb");
      const engine = new NullEngine();
      try {
        const scene = new Scene(engine);
        const renderer = new RibbonRenderer(scene);
        const frame = bundle.trajectory.get(0);
        if (!frame) throw new Error("Missing protein frame");
        const app = {
          artist: { drawRibbon: renderer.syncFromFrame.bind(renderer) },
        } as unknown as MolecularObject;
        new DrawRibbonModifier().apply(frame, createDefaultContext(frame, app));

        expect(scene.meshes).toHaveLength(3);
        const [a1, a2, b] = scene.meshes;
        // The entire first mesh ends before the second starts along z.
        expect(a1.getBoundingInfo().maximum.z).toBeLessThan(7);
        expect(a2.getBoundingInfo().minimum.z).toBeGreaterThan(13);
        expect(a1.metadata).toMatchObject({
          chainId: "A",
          chainIndex: 0,
          resSeqs: [1, 2],
        });
        expect(a2.metadata).toMatchObject({
          chainId: "A",
          chainIndex: 0,
          resSeqs: [6, 7],
          resNames: ["SER", "ILE"],
        });
        expect(a2.metadata.resSeqs[a2.metadata.residueOfStep[0]]).toBe(6);
        expect(b.metadata).toMatchObject({
          chainId: "B",
          chainIndex: 1,
          resSeqs: [1, 2],
        });
        const colorA = new Float32Array(chainColor(0));
        const colorB = new Float32Array(chainColor(1));
        expect(endColors(a1)).toEqual([colorA, colorA]);
        expect(endColors(a2)).toEqual([colorA, colorA]);
        expect(endColors(b)).toEqual([colorB, colorB]);

        renderer.syncFromFrame(frame, {
          ...DEFAULT_RIBBON_STYLE,
          colorMode: "spectrum",
        });
        const step = includeIsolated ? 1 / 4 : 1 / 3;
        const spectrum = (t: number) => new Float32Array(spectrumColor(t));
        expect(scene.meshes.map(endColors)).toEqual([
          [spectrum(0), spectrum(step)],
          [spectrum(1 - step), spectrum(1)],
          [spectrum(0), spectrum(1)],
        ]);
      } finally {
        engine.dispose();
        bundle.dispose();
      }
    },
  );
});
