import { describe, expect, it } from "@rstest/core";
import {
  DEFAULT_BOND_SCREEN_PX,
  MAX_SCALE,
  ViewportCoords,
} from "../../src/board/coords";
import { ViewportController } from "../../src/board/viewport";
import { DEFAULT_BOND_LENGTH } from "../../src/geometry/snap";

describe("ViewportController", () => {
  it("zoomAtScreen keeps world point under cursor fixed", () => {
    const coords = new ViewportCoords();
    coords.resize(200, 200, 1);
    coords.setScale(DEFAULT_BOND_SCREEN_PX);
    coords.setPan(0, 0);
    const ctrl = new ViewportController(coords);
    const sx = 100;
    const sy = 100;
    const before = coords.screenToDoc(sx, sy);
    ctrl.zoomAtScreen(sx, sy, 1.2);
    const after = coords.screenToDoc(sx, sy);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it("honors host zoom limits without jumping from a fitted view outside them", () => {
    const coords = new ViewportCoords();
    coords.resize(200, 200, 1);
    const ctrl = new ViewportController(coords, [12, 160]);
    coords.setScale(4);
    ctrl.zoomAtScreen(100, 100, 0.5);
    expect(coords.getScale()).toBe(4);
    ctrl.zoomAtScreen(100, 100, 2);
    expect(coords.getScale()).toBe(8);
    ctrl.zoomAtScreen(100, 100, 40);
    expect(coords.getScale()).toBe(160);
    ctrl.zoomAtScreen(100, 100, 0.01);
    expect(coords.getScale()).toBe(12);
  });

  it("fitToAtoms does not blow a single hexagon past MAX_SCALE", () => {
    const coords = new ViewportCoords();
    // Tiny sidebar canvas where old fit would use scale > 100
    coords.resize(280, 220, 1);
    const ctrl = new ViewportController(coords);
    // Regular hexagon of default bonds: R = DEFAULT_BOND_LENGTH
    const atoms = Array.from({ length: 6 }, (_, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / 6;
      return {
        x: DEFAULT_BOND_LENGTH * Math.cos(ang),
        y: DEFAULT_BOND_LENGTH * Math.sin(ang),
      };
    });
    ctrl.fitToAtoms(atoms);
    expect(coords.getScale()).toBeLessThanOrEqual(MAX_SCALE);
    expect(coords.getBondPx()).toBeLessThanOrEqual(DEFAULT_BOND_SCREEN_PX);
  });

  it("fits empty, sprawling and lone-ring drawings at 30, 16 and 30 px bonds", () => {
    const coords = new ViewportCoords();
    coords.resize(4000, 4000, 1);
    const ctrl = new ViewportController(coords);
    ctrl.fitToAtoms([]);
    expect(coords.getBondPx()).toBeCloseTo(30, 9);
    // Far apart atoms in a small canvas: fit would shrink past the floor.
    coords.resize(200, 200, 1);
    ctrl.fitToAtoms([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
    expect(coords.getBondPx()).toBeCloseTo(16, 9);
    // A lone hexagon in a large panel stops at the 30 px default bond.
    coords.resize(4000, 4000, 1);
    ctrl.fitToAtoms([
      { x: 0, y: DEFAULT_BOND_LENGTH },
      { x: 0, y: -DEFAULT_BOND_LENGTH },
    ]);
    expect(coords.getBondPx()).toBeCloseTo(30, 9);
  });

  it("limits wheel zoom to bonds between 8 and 54 px on screen", () => {
    const coords = new ViewportCoords();
    coords.resize(200, 200, 1);
    const ctrl = new ViewportController(coords);
    ctrl.zoomAtScreen(100, 100, 100);
    expect(coords.getBondPx()).toBeCloseTo(54, 9);
    ctrl.zoomAtScreen(100, 100, 1e-4);
    expect(coords.getBondPx()).toBeCloseTo(8, 9);
  });
});
