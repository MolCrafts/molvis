import { CommandManager } from "@molcrafts/molvis-core/command";
import { describe, expect, it } from "@rstest/core";
import "../../setup_wasm";
import type { MolvisApp } from "../../../src/app";
import { SliceModifier } from "../../../src/modifiers/SliceModifier";
import { RPCRouter } from "../../../src/transport/rpc/router";

function request(params: Record<string, unknown>) {
  return {
    jsonrpc: "2.0" as const,
    id: 1,
    method: "pipeline.set_params",
    params,
  };
}

function appWith(slice: SliceModifier) {
  let applied = 0;
  const app = {
    modifierPipeline: { modifiers: () => [slice], session: () => undefined },
    commandManager: new CommandManager({ events: { emit() {} } }),
    applyPipeline: async () => {
      applied += 1;
      return null;
    },
  } as unknown as MolvisApp;
  return { app, applied: () => applied };
}

describe("pipeline.set_params", () => {
  it("applies a patch the schema accepts and replies with every parameter", async () => {
    const slice = new SliceModifier("cut");
    const { app, applied } = appWith(slice);
    const reply = await new RPCRouter(app).execute(
      request({ id: "cut", params: { offset: 3, normal: [0, 0, 1] } }),
    );
    expect(reply.content.error).toBeUndefined();
    expect(reply.content.result).toMatchObject({
      success: true,
      params: { offset: 3, normal: [0, 0, 1], invert: false },
    });
    expect(applied()).toBe(1);
  });

  it("refuses a patch that breaks the schema whole, naming each problem", async () => {
    const slice = new SliceModifier("cut");
    const { app, applied } = appWith(slice);
    const reply = await new RPCRouter(app).execute(
      request({ id: "cut", params: { offset: 3, slabThickness: -1, tilt: 1 } }),
    );
    const message = String(reply.content.error?.message);
    expect(message).toContain("slabThickness: must be >= 0");
    expect(message).toContain("tilt: unknown parameter");
    expect(slice.offset).toBe(0);
    expect(applied()).toBe(0);
  });
});
