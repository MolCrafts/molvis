import { describe, expect, it } from "@rstest/core";
import { findRepresentation } from "../../src/artist/representation";
import {
  getVanDerWaalsRadius,
  isMetalElement,
} from "../../src/system/elements";

describe("representation catalog", () => {
  it("does not accept legacy names or aliases", () => {
    for (const legacy of ["Ball and Stick", "ball_and_stick", "stick"]) {
      expect(() => findRepresentation(legacy)).toThrow(
        /Unknown representation/,
      );
    }
  });

  it("assigns capability-specific geometry policies", () => {
    expect(findRepresentation("spacefill").atomRadiusMode).toBe("vdw");
    expect(findRepresentation("tube").atomVisibility).toBe("tube-joints");
    expect(findRepresentation("metal-tube").atomVisibility).toBe(
      "metal-tube-joints",
    );
    expect(findRepresentation("skeletal").hideCarbonHydrogens).toBe(true);
    expect(findRepresentation("graph").bondOrderMode).toBe("single");
  });
});

describe("physical element capabilities", () => {
  it("uses a genuine vdW radius table for spacefill", () => {
    expect(getVanDerWaalsRadius("C")).toBeCloseTo(1.91, 3);
    expect(getVanDerWaalsRadius("o")).toBeCloseTo(1.715, 3);
  });

  it("recognizes metals without classifying metalloids as metals", () => {
    expect(isMetalElement("Fe")).toBe(true);
    expect(isMetalElement("al")).toBe(true);
    expect(isMetalElement("Si")).toBe(false);
  });
});
