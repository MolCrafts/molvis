import type { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { EditMode } from "../../src/mode/edit";
import { stageEditMolecule } from "../../src/mode/edit_stamp";

function frameStub(): Frame & { freed: boolean } {
  const frame = {
    freed: false,
    free() {
      frame.freed = true;
    },
  };
  return frame as Frame & { freed: boolean };
}

describe("stageEditMolecule", () => {
  it("frees the frame when Edit mode is not active", () => {
    const frame = frameStub();
    const app = { mode: { name: "view" } } as unknown as MolvisApp;
    expect(() => stageEditMolecule(app, frame)).toThrow(/Edit mode/);
    expect(frame.freed).toBe(true);
  });

  it("arms Edit mode with the frame, frees the one it replaces and tells the tool UI", () => {
    const emitted: string[] = [];
    const mode = Object.create(EditMode.prototype) as EditMode;
    const app = {
      mode,
      events: { emit: (name: string) => emitted.push(name) },
    } as unknown as MolvisApp;
    (mode as unknown as { _app: MolvisApp })._app = app;

    const first = frameStub();
    stageEditMolecule(app, first);
    expect(mode.pendingMolecule).toBe(first);
    expect(first.freed).toBe(false);

    const second = frameStub();
    stageEditMolecule(app, second);
    expect(mode.pendingMolecule).toBe(second);
    expect(first.freed).toBe(true);
    expect(second.freed).toBe(false);
    expect(emitted).toEqual(["edit-tool-change", "edit-tool-change"]);
  });
});
