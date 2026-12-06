import { describe, expect, it } from "@rstest/core";
import {
  decodePickingColor,
  encodePickingColor,
  MAX_PICK_INSTANCE,
} from "../src/picker";

/** Mirror the RGBA8 render target: each normalized channel lands as a byte. */
function toBytes(rgba: readonly number[]): Uint8Array {
  return Uint8Array.from(rgba, (c) => Math.round(c * 255));
}

/** The picking shader writes the mesh's layer into the first channel. */
function rendered(layer: number, instance: number): Uint8Array {
  const bytes = toBytes(encodePickingColor(instance));
  bytes[0] = layer;
  return bytes;
}

describe("picking color encoding", () => {
  it("distinguishes instances past one million atoms", () => {
    const beyond = 1_048_576 + 5;
    expect(decodePickingColor(rendered(1, beyond))).toEqual({
      layer: 1,
      instance: beyond,
    });
    expect(decodePickingColor(rendered(1, 5))).toEqual({
      layer: 1,
      instance: 5,
    });
  });

  it("keeps layers apart at the same instance", () => {
    expect(decodePickingColor(rendered(2, 0))).toEqual({
      layer: 2,
      instance: 0,
    });
    expect(decodePickingColor(rendered(255, 0))).toEqual({
      layer: 255,
      instance: 0,
    });
  });

  it("leaves the layer channel to the shader", () => {
    expect(encodePickingColor(MAX_PICK_INSTANCE)[0]).toBe(0);
  });

  it("round-trips the largest encodable instance", () => {
    expect(MAX_PICK_INSTANCE).toBe(2 ** 24 - 1);
    expect(decodePickingColor(rendered(3, MAX_PICK_INSTANCE))).toEqual({
      layer: 3,
      instance: MAX_PICK_INSTANCE,
    });
  });

  it("rejects an instance it cannot encode instead of aliasing it", () => {
    expect(() => encodePickingColor(MAX_PICK_INSTANCE + 1)).toThrow(RangeError);
    expect(() => encodePickingColor(-1)).toThrow(RangeError);
  });

  it("decodes the cleared background as no hit", () => {
    expect(decodePickingColor(new Uint8Array([0, 0, 0, 0]))).toBeNull();
    expect(decodePickingColor(new Uint8Array([0, 0, 0, 7]))).toBeNull();
  });
});
