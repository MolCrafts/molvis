import { Vector3 } from "@babylonjs/core";
import { toDomainUint } from "@molcrafts/molvis-core";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it } from "@rstest/core";
import { setComputeRuntimeForTests } from "../../src/compute/runtime";
import { installInProcessSurfaceHost } from "../workload_test_helpers";
import "../setup_wasm";
import { BALL_AND_STICK } from "../../src/artist/representation";
import { DeleteSelectedModifier } from "../../src/modifiers/DeleteSelectedModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { MolecularSurfaceModifier } from "../../src/modifiers/MolecularSurfaceModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { services } from "./scene_fixture";

const RESIDUES = 6;
/** Backbone of one residue, offsets from its CA (Å). */
const BACKBONE: ReadonlyArray<readonly [string, string, number, number]> = [
  ["N", "N", -1.2, 0.6],
  ["CA", "C", 0, 0],
  ["C", "C", 1.2, 0.6],
  ["O", "O", 1.2, 1.8],
];

/** A straight poly-Ala backbone along x, CAs 3.8 Å apart, chain A. */
function protein(): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  const rows = Array.from({ length: RESIDUES }, (_, r) =>
    BACKBONE.map(([name, element, dx, dy]) => ({
      name,
      element,
      x: 3.8 * r + dx,
      y: dy,
      res: r + 1,
    })),
  ).flat();
  atoms.set(
    "x",
    Float64Array.from(rows, (a) => a.x),
  );
  atoms.set(
    "y",
    Float64Array.from(rows, (a) => a.y),
  );
  atoms.set("z", new Float64Array(rows.length));
  atoms.set(
    "element",
    rows.map((a) => a.element),
  );
  atoms.set(
    "name",
    rows.map((a) => a.name),
  );
  atoms.set(
    "res_name",
    rows.map(() => "ALA"),
  );
  atoms.set("res_id", toDomainUint(rows.map((a) => a.res)));
  atoms.set(
    "chain",
    rows.map(() => "A"),
  );
  return frame;
}

/** C–O–C in its own frame, at the origin. */
function ligand(): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([-1.2, 0, 1.2]));
  atoms.set("y", new Float64Array(3));
  atoms.set("z", new Float64Array(3));
  atoms.set("element", ["C", "O", "C"]);
  const bonds = frame.createBlock("bonds");
  bonds.set("atomi", toDomainUint([0, 1]));
  bonds.set("atomj", toDomainUint([1, 2]));
  return frame;
}

function meshesUnder(object: MolecularObject, prefix: string) {
  return object.services.world.scene.meshes.filter(
    (mesh) => mesh.parent === object.root && mesh.name.startsWith(prefix),
  );
}

/** Residue ids a named selection names in the object's drawn frame. */
function residuesOf(object: MolecularObject, frame: Frame, name: string) {
  const rows = object.selections.masks(frame).get(name)?.getIndices() ?? [];
  const resIds = frame.get("atoms").copy("res_id") as BigUint64Array;
  return [...new Set(rows.map((row) => Number(resIds[row])))];
}

afterEach(() => setComputeRuntimeForTests(null));

describe("M2 acceptance: protein and ligand as two objects", () => {
  it("draws cartoon, ball-and-stick and a pocket surface, each placed and kept", async () => {
    const scene = new MolecularScene(services());
    const prot = await scene.load("protein", new MemoryDataSource(protein()));
    const lig = await scene.load("ligand", new MemoryDataSource(ligand()));

    // Each object is placed on its own: the ligand sits over residue 5.
    lig.root.position = new Vector3(3.8 * 4, 4, 0);
    prot.root.position = new Vector3(0, 0, 0);

    // The ligand in ball-and-stick, in its own colour.
    const sticks = lig.layers.add({
      name: "ligand",
      selection: null,
      representation: BALL_AND_STICK,
      style: { color: "#ff00ff" },
    });

    // The pocket: protein residues with an atom within 5 Å of the ligand.
    prot.selections.create("near", {
      kind: "atoms",
      atoms: scene.atomsNear(prot, lig, 5),
    });
    prot.selections.create("pocket", {
      kind: "expression",
      expression: "byres $near",
    });
    const pocket = new ExpressionSelectionModifier("pocket-step", "$pocket");
    installInProcessSurfaceHost();
    const surface = new MolecularSurfaceModifier("pocket-surface");
    prot.pipeline.addModifier(pocket);
    prot.pipeline.addModifier(surface);
    prot.pipeline.setSelectionScope(surface.id, pocket.id);

    let { frame } = await prot.render();
    await lig.render();

    expect(meshesUnder(prot, "ribbon_").length).toBeGreaterThan(0);
    expect(meshesUnder(prot, "surface_").length).toBeGreaterThan(0);
    const drawing = lig.layerDrawing(sticks.id);
    expect(drawing?.artist.atomMesh.forcedInstanceCount).toBe(3);
    expect(drawing?.artist.bondMesh.forcedInstanceCount).toBe(2);
    expect(drawing?.artist.atomMesh.parent).toBe(lig.root);
    expect(residuesOf(prot, frame, "pocket")).toEqual([4, 5, 6]);

    // Moving the protein moves its cartoon and surface, not the ligand.
    prot.root.position = new Vector3(0, 0, 10);
    prot.root.computeWorldMatrix(true);
    lig.root.computeWorldMatrix(true);
    const ribbon = meshesUnder(prot, "ribbon_")[0];
    expect(ribbon.computeWorldMatrix(true).getTranslation().z).toBe(10);
    expect(
      drawing?.artist.atomMesh.computeWorldMatrix(true).getTranslation().z,
    ).toBe(0);

    // Delete the first two residues: the pocket still names residues 4-6.
    const head = new ExpressionSelectionModifier("head", "res_id <= 2");
    const drop = new DeleteSelectedModifier("drop-head");
    prot.pipeline.addModifier(head);
    prot.pipeline.addModifier(drop);
    prot.pipeline.setSelectionScope(drop.id, head.id);
    ({ frame } = await prot.render());
    expect(frame.get("atoms").nRows).toBe(4 * (RESIDUES - 2));
    expect(residuesOf(prot, frame, "pocket")).toEqual([4, 5, 6]);
    expect(meshesUnder(prot, "surface_").length).toBeGreaterThan(0);
  });
});
