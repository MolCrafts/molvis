import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { RPCRouter } from "../../src/transport/rpc/router";

/** What a controller can do over RPC that the page can do by hand. */
const REQUIRED = [
  // Files in and out.
  "scene.load_file",
  "scene.export",
  // Analyses.
  "analysis.list",
  "analysis.run",
  // Measurement.
  "measure.distance",
  "measure.angle",
  "measure.dihedral",
  // Editing and building.
  "edit.delete_atoms",
  "edit.delete_bonds",
  "edit.set_element",
  "edit.set_bond_order",
];

describe("RPC covers the page's operations", () => {
  it("serves every required method", () => {
    const missing = REQUIRED.filter((name) => !commands.has(name));
    expect(missing).toEqual([]);
  });

  it("reaches a plugin command by name", async () => {
    const remove = commands.register({
      name: "plugin.demo.echo",
      title: "Echo",
      description: "Plugin command",
      params: {},
      unchecked: true,
      run: (_app, params) => params,
    });
    try {
      const reply = await new RPCRouter({} as MolvisApp).execute({
        jsonrpc: "2.0",
        id: 1,
        method: "plugin.demo.echo",
        params: { word: "hi" },
      });
      expect(reply.content.result).toEqual({ word: "hi" });
    } finally {
      remove();
    }
  });
});
