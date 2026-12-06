import { describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { CameraAnimateCommand } from "../../src/commands";
import { commands } from "../../src/commands/catalog";

/**
 * camera.animate is a transient, RPC-exposed command: it must be in the
 * command registry, and its undo() must return `this` (it never enters the
 * undo history — mirrors TakeSnapshotCommand).
 */
describe("camera.animate command (ac-014)", () => {
  it("is in the command registry", () => {
    expect(commands.has("camera.animate")).toBe(true);
  });

  it("undo() returns the command instance (transient)", () => {
    const cmd = new CameraAnimateCommand({} as MolvisApp, {});
    expect(cmd.undo()).toBe(cmd);
  });
});
