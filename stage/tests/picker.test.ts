import { describe, expect, it } from "@rstest/core";
import {
  decodePickingColor,
  encodePickingColor,
  MAX_PICK_INSTANCE,
  PICK_TARGET,
} from "../src/picker";

/** Mirror the RGBA8 render target: each normalized channel lands as a byte. */
function toBytes(rgba: readonly number[]): Uint8Array {
  return Uint8Array.from(rgba, (c) => Math.round(c * 255));
}

function roundTrip(
  target: (typeof PICK_TARGET)[keyof typeof PICK_TARGET],
  i: number,
) {
  return decodePickingColor(toBytes(encodePickingColor(target, i)));
}

describe("picking color encoding", () => {
  it("distinguishes instances past one million atoms", () => {
    const beyond = 1_048_576 + 5;
    expect(roundTrip(PICK_TARGET.atom, beyond)).toEqual({
      target: PICK_TARGET.atom,
      instance: beyond,
    });
    expect(roundTrip(PICK_TARGET.atom, 5)).toEqual({
      target: PICK_TARGET.atom,
      instance: 5,
    });
  });

  it("keeps atom and bond targets apart at the same instance", () => {
    expect(roundTrip(PICK_TARGET.bond, 0)).toEqual({
      target: PICK_TARGET.bond,
      instance: 0,
    });
    expect(roundTrip(PICK_TARGET.atom, 0)).toEqual({
      target: PICK_TARGET.atom,
      instance: 0,
    });
  });

  it("round-trips the largest encodable instance", () => {
    expect(roundTrip(PICK_TARGET.bond, MAX_PICK_INSTANCE)).toEqual({
      target: PICK_TARGET.bond,
      instance: MAX_PICK_INSTANCE,
    });
  });

  it("rejects an instance it cannot encode instead of aliasing it", () => {
    expect(() =>
      encodePickingColor(PICK_TARGET.atom, MAX_PICK_INSTANCE + 1),
    ).toThrow(RangeError);
    expect(() => encodePickingColor(PICK_TARGET.atom, -1)).toThrow(RangeError);
  });

  it("decodes the cleared background as no hit", () => {
    expect(decodePickingColor(new Uint8Array([0, 0, 0, 0]))).toBeNull();
  });
});
