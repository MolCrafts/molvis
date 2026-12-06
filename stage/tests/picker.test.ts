import { Effect } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import {
  ATOM_IMPOSTOR_SPEC,
  BOND_IMPOSTOR_SPEC,
} from "../src/artist/material_spec";
import { decodePickId, MAX_PICK_ID, splitPickBase } from "../src/picker";
import { registerImpostorShaders } from "../src/shaders/impostor";

/**
 * The picking shader writes `base + gl_InstanceID + 1` as four bytes, most
 * significant first. This mirrors it.
 */
function rendered(id: number): Uint8Array {
  return Uint8Array.of(
    id >>> 24,
    (id >>> 16) & 255,
    (id >>> 8) & 255,
    id & 255,
  );
}

describe("32-bit pick ids", () => {
  it("round-trips ids across the whole 32-bit range", () => {
    for (const id of [
      1,
      255,
      2 ** 24 - 1,
      2 ** 24,
      2 ** 24 + 7,
      3e9,
      MAX_PICK_ID,
    ]) {
      expect(decodePickId(rendered(id))).toBe(id);
    }
    expect(MAX_PICK_ID).toBe(2 ** 32 - 1);
  });

  it("decodes the cleared background as no hit", () => {
    expect(decodePickId(new Uint8Array(4))).toBeNull();
  });

  it("passes a base to the shader as two exact 16-bit halves", () => {
    for (const base of [0, 65_535, 65_536, 2 ** 24 + 3, MAX_PICK_ID - 1]) {
      const [hi, lo] = splitPickBase(base);
      expect(hi * 65_536 + lo).toBe(base);
      expect(hi).toBeLessThan(65_536);
      expect(lo).toBeLessThan(65_536);
    }
  });

  it("derives the id from the draw, not a per-instance buffer", () => {
    registerImpostorShaders();
    for (const shader of ["sphereImpostor", "bondImpostor"]) {
      const vertex = Effect.ShadersStore[`${shader}VertexShader`];
      expect(vertex).toContain("gl_InstanceID");
      expect(vertex).not.toContain("instancePickingColor");
    }
    for (const spec of [ATOM_IMPOSTOR_SPEC, BOND_IMPOSTOR_SPEC]) {
      expect(JSON.stringify(spec)).not.toContain("instancePickingColor");
    }
  });
});
