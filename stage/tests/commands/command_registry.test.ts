import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { CommandRegistry } from "../../src/commands/registry";
import { ParamError } from "../../src/pipeline/param_schema";
import { RPCRouter } from "../../src/transport/rpc/router";

const app = {} as MolvisApp;

function demo(): CommandRegistry {
  const registry = new CommandRegistry();
  registry.register({
    name: "demo.move",
    title: "Move atom",
    description: "Move one atom along x",
    params: {
      id: {
        kind: "number",
        label: "Atom",
        description: "Atom id",
        default: 0,
        integer: true,
        min: 0,
        required: true,
      },
      distance: { kind: "number", label: "Distance", default: 1, unit: "Å" },
    },
    run: (_app, params) => params,
  });
  return registry;
}

describe("CommandRegistry", () => {
  it("fills defaults and hands the checked params to the command", async () => {
    expect(await demo().execute("demo.move", app, { id: 3 })).toEqual({
      id: 3,
      distance: 1,
    });
  });

  it("refuses missing, unknown and ill-typed params before running", () => {
    const registry = demo();
    expect(() => registry.execute("demo.move", app, {})).toThrow(ParamError);
    expect(() => registry.execute("demo.move", app, {})).toThrow(
      /id: required/,
    );
    expect(() =>
      registry.execute("demo.move", app, { id: 3, speed: 2 }),
    ).toThrow(/speed: unknown parameter/);
    expect(() => registry.execute("demo.move", app, { id: -1 })).toThrow(
      /id: must be >= 0/,
    );
  });

  it("describes a command as JSON Schema", () => {
    expect(demo().describe("demo.move")).toEqual({
      name: "demo.move",
      title: "Move atom",
      description: "Move one atom along x",
      params: {
        type: "object",
        properties: {
          id: {
            type: "integer",
            title: "Atom",
            description: "Atom id",
            minimum: 0,
          },
          distance: {
            type: "number",
            title: "Distance",
            default: 1,
            "x-unit": "Å",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
    });
  });
});

function rpc(method: string, params: Record<string, unknown> = {}) {
  return { jsonrpc: "2.0" as const, id: 1, method, params };
}

describe("one registry behind RPC", () => {
  it("rpc.describe covers every RPC method and every scene command", async () => {
    const reply = await new RPCRouter(app).execute(rpc("rpc.describe"));
    const described = (
      reply.content.result as { commands: { name: string }[] }
    ).commands.map((c) => c.name);
    expect(described).toContain("camera.fit");
    expect(described).toContain("overlay.add");
    expect(described).toContain("rpc.describe");
    expect(described).toEqual(commands.list());

    const listed = await new RPCRouter(app).execute(rpc("rpc.list_methods"));
    expect((listed.content.result as { methods: string[] }).methods).toEqual(
      described,
    );
  });

  it("checks params against the schema before a handler runs", async () => {
    const reply = await new RPCRouter(app).execute(
      rpc("scene.seek_frame", { index: "first" }),
    );
    expect(reply.content.error?.code).toBe(-32602);
    expect(reply.content.error?.message).toContain("index: must be");
  });
});
