import type { PointerInfo } from "@babylonjs/core";
import { isMac } from "@molcrafts/molvis-core/platform";
import { expect, it } from "@rstest/core";
import "../setup_wasm";
import { readBackboneBlock } from "../../src/artist/ribbon/backbone_block";
import { readFrames } from "../../src/io/reader";
import { SelectMode } from "../../src/mode/select";
import { DrawRibbonModifier } from "../../src/pipeline/draw_ribbon";
import type { PipelineContext } from "../../src/pipeline/types";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";

const pdb = `ATOM      1  N   ALA A   1       1.000   2.000   3.000  1.00 10.00           N
ATOM      2  CA  ALA A   1       2.450   2.000   3.000  1.00 10.00           C
ATOM      3  N   GLY A   2       3.000   4.000   5.000  1.00 10.00           N
ATOM      4  CA  GLY A   2       4.450   4.000   5.000  1.00 10.00           C
CONECT    1    2
END
`;

it("extends atom, bond and ribbon clicks into the active selection with Shift", async () => {
  const [frame] = readFrames(pdb, "residues.pdb");
  try {
    const sceneIndex = new SceneIndex();
    const { atoms, bonds } = sceneIndex.metaRegistry;
    atoms.setFrame(frame);
    bonds.setFrame(frame);
    const sm = new SelectionManager(sceneIndex);
    let active = sm.getState();
    let hit: unknown;
    const app = {
      system: { frame },
      world: { sceneIndex, selectionManager: sm, scene: {} },
      pickAtPointer: () => hit,
      writeLiveSelectionToActive() {
        active = sm.getState();
      },
    };
    // Exercise the pointer handler without installing browser listeners.
    const mode: SelectMode = Object.create(SelectMode.prototype, {
      _app: { value: app },
    });
    const click = (target: unknown, event = {}) => {
      hit = target;
      return mode._on_left_up({ event } as PointerInfo);
    };
    const shift = { shiftKey: true };
    const toggle = { ctrlKey: !isMac, metaKey: isMac };
    const atom = { type: "atom", metadata: atoms.getMeta(0) };
    const bond = { type: "bond", metadata: bonds.getMeta(0) };
    const ribbon = { type: "ribbon", chainId: "A", resSeq: 2 };

    await click(atom);
    await click(bond, shift);
    expect(active.bonds).toEqual(new Set([0]));
    expect(active.atoms).toEqual(new Set([0]));
    await click({ type: "atom", metadata: atoms.getMeta(1) }, shift);
    await click(ribbon, shift);
    expect(active.atoms).toEqual(new Set([0, 1, 2, 3]));
    expect(active.bonds).toEqual(new Set([0]));

    for (const target of [atom, bond, ribbon, { type: "empty" }, null]) {
      await click(target, shift);
      expect(sm.getState().atoms).toEqual(new Set([0, 1, 2, 3]));
      expect(sm.getState().bonds).toEqual(new Set([0]));
    }
    await click(ribbon, { ...shift, ...toggle });
    expect(active.atoms).toEqual(new Set([0, 1]));
    await click(atom, toggle);
    expect(active.atoms).toEqual(new Set([1]));
    await click(bond);
    expect(active.atoms.size).toBe(0);
    expect(active.bonds).toEqual(new Set([0]));
    await click(null);
    expect(active.bonds.size).toBe(0);
  } finally {
    frame.free();
  }
});

// Two drawable segments separated by a gap. Chain B has the same residue
// numbers, so matching on sequence number alone would include unrelated atoms.
const splitPdb = `ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 10.00           C
ATOM      2  CA  GLY A   2       3.800   0.000   0.000  1.00 10.00           C
ATOM      3  N   ALA A   8      18.550   0.000   0.000  1.00 10.00           N
ATOM      4  CA  ALA A   8      20.000   0.000   0.000  1.00 10.00           C
ATOM      5  CA  GLY A   9      23.800   0.000   0.000  1.00 10.00           C
ATOM      6  CA  ALA B   1       0.000  10.000   0.000  1.00 10.00           C
ATOM      7  CA  ALA B   8      20.000  10.000   0.000  1.00 10.00           C
CONECT    3    4
END
`;

for (const chain of ["named", "blank", "blank alongside A"]) {
  for (const segment of [0, 1]) {
    it(`Shift-click extends a ${chain} chain on ribbon segment ${segment + 1}`, async () => {
      const input =
        chain === "named" ? splitPdb : splitPdb.replaceAll(" A   ", "     ");
      const [frame] = readFrames(
        chain === "blank alongside A"
          ? input.replaceAll(" B   ", " A   ")
          : input,
        "split.pdb",
      );
      try {
        new DrawRibbonModifier().apply(frame, {
          app: { artist: { drawRibbon() {} } },
        } as unknown as PipelineContext);
        const { chainId, residues } = readBackboneBlock(frame)[segment];
        const { resSeq } = residues[0];
        expect(resSeq).toBe(segment === 0 ? 1 : 8);

        const sceneIndex = new SceneIndex();
        sceneIndex.metaRegistry.atoms.setFrame(frame);
        sceneIndex.metaRegistry.bonds.setFrame(frame);
        const sm = new SelectionManager(sceneIndex);
        sm.apply({ type: "replace", atoms: [1], bonds: [0] });
        let active = sm.getState();
        const app = {
          system: { frame },
          world: { sceneIndex, selectionManager: sm, scene: {} },
          pickAtPointer: () => ({ type: "ribbon", chainId, resSeq }),
          writeLiveSelectionToActive() {
            active = sm.getState();
          },
        };
        const mode: SelectMode = Object.create(SelectMode.prototype, {
          _app: { value: app },
        });
        await mode._on_left_up({ event: { shiftKey: true } } as PointerInfo);
        const expected = new Set(segment === 0 ? [0, 1] : [1, 2, 3]);
        expect(sm.getSelectedAtomIds()).toEqual(expected);
        expect(active.atoms).toEqual(expected);
        expect(active.bonds).toEqual(new Set([0]));
      } finally {
        frame.free();
      }
    });
  }
}

// Both source chains are continuous. Only a renderer-generated break label
// may be removed when mapping a picked ribbon back to its atoms.
for (const label of ["AB", "A__brk1", "A__brk_tail"]) {
  it(`Shift-click selects the literal mmCIF chain ${label} without selecting A`, async () => {
    const cif = `data_ribbons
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
_atom_site.occupancy
_atom_site.B_iso_or_equiv
_atom_site.pdbx_PDB_model_num
ATOM 1 C CA ALA A 1 0.0 0.0 0.0 1.0 20.0 1
ATOM 2 C CA GLY A 2 3.8 0.0 0.0 1.0 20.0 1
ATOM 3 C CA ALA ${label} 1 0.0 9.0 0.0 1.0 20.0 1
ATOM 4 C CA GLY ${label} 2 3.8 9.0 0.0 1.0 20.0 1
`;
    const [frame] = readFrames(cif, "chains.cif");
    try {
      new DrawRibbonModifier().apply(frame, {
        app: { artist: { drawRibbon() {} } },
      } as unknown as PipelineContext);
      const picked = readBackboneBlock(frame).find(
        (chain) => chain.residues[0].ca?.y === 9,
      );
      if (!picked) throw new Error("Missing second ribbon");
      const sceneIndex = new SceneIndex();
      sceneIndex.metaRegistry.atoms.setFrame(frame);
      const sm = new SelectionManager(sceneIndex);
      sm.apply({ type: "replace", atoms: [1] });
      let active = sm.getState();
      const app = {
        system: { frame },
        world: { sceneIndex, selectionManager: sm, scene: {} },
        pickAtPointer: () => ({
          type: "ribbon",
          chainId: picked.chainId,
          resSeq: picked.residues[0].resSeq,
        }),
        writeLiveSelectionToActive() {
          active = sm.getState();
        },
      };
      const mode: SelectMode = Object.create(SelectMode.prototype, {
        _app: { value: app },
      });
      await mode._on_left_up({ event: { shiftKey: true } } as PointerInfo);
      expect(sm.getSelectedAtomIds()).toEqual(new Set([1, 2]));
      expect(active.atoms).toEqual(new Set([1, 2]));
    } finally {
      frame.free();
    }
  });
}
