import type { Scene } from "@babylonjs/core";
import { afterEach, describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { CommandManager } from "../../src/commands/manager";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import {
  listOverlayTypes,
  registerOverlayType,
} from "../../src/overlays/overlay_types";
import type { Overlay } from "../../src/overlays/types";
import { RPCRouter } from "../../src/transport/rpc/router";

interface ToyProps {
  size: number;
  tag?: string;
}

/** An overlay with no meshes: enough to round-trip through the registry. */
class ToyOverlay implements Overlay {
  static built = 0;
  readonly type = "toy";
  visible = true;
  disposed = false;

  constructor(
    readonly id: string,
    readonly props: ToyProps,
  ) {}

  dispose(): void {
    this.disposed = true;
  }
}

const TOY_TYPE = {
  type: "toy",
  label: "Toy",
  params: {
    size: {
      kind: "number",
      label: "Size",
      default: 1,
      min: 0,
      required: true,
    },
    tag: {
      kind: "string",
      label: "Tag",
      default: null,
      nullable: true,
    },
  },
  create: (_app: MolvisApp, props: ToyProps) =>
    new ToyOverlay(`toy_${++ToyOverlay.built}`, props),
} as const;

function toyApp(): MolvisApp {
  const app = {
    events: { emit() {} },
    overlayManager: new OverlayManager({} as Scene),
    syncAnchoredOverlay() {},
  } as unknown as MolvisApp;
  (app as { commandManager: CommandManager }).commandManager =
    new CommandManager(app);
  return app;
}

const disposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function registerToy(): () => void {
  const dispose = registerOverlayType(TOY_TYPE);
  disposers.push(dispose);
  return dispose;
}

describe("overlay type registry", () => {
  it("lists the built-in types", () => {
    expect(listOverlayTypes().map((t) => t.type)).toEqual(
      expect.arrayContaining([
        "arrow3d",
        "arrow2d",
        "text_label",
        "vector_field",
      ]),
    );
  });

  it("builds a registered type through overlay.add, and undo of a removal rebuilds it", async () => {
    registerToy();
    const app = toyApp();

    const { id } = (await commands.execute("overlay.add", app, {
      type: "toy",
      props: { size: 2, tag: "a" },
    })) as { id: string };
    const added = app.overlayManager.get(id) as ToyOverlay;
    expect(added).toBeInstanceOf(ToyOverlay);
    expect(added.props).toEqual({ size: 2, tag: "a" });

    await commands.execute("overlay.remove", app, { id });
    expect(app.overlayManager.size).toBe(0);
    expect(added.disposed).toBe(true);

    await commands.execute("history.undo", app);
    const [rebuilt] = app.overlayManager.list() as ToyOverlay[];
    expect(rebuilt).toBeInstanceOf(ToyOverlay);
    expect(rebuilt).not.toBe(added);
    expect(rebuilt.props).toEqual({ size: 2, tag: "a" });
  });

  it("checks props against the type's params", async () => {
    registerToy();
    const router = new RPCRouter(toyApp());
    const reply = await router.execute({
      jsonrpc: "2.0",
      id: 1,
      method: "overlay.add",
      params: { type: "toy", props: { size: -1, colour: "#fff" } },
    });
    expect(reply.content.error?.code).toBe(-32602);
    expect(reply.content.error?.message).toContain("props.size: must be >= 0");
    expect(reply.content.error?.message).toContain(
      "props.colour: unknown parameter",
    );
  });

  it("refuses a type once its disposer ran", async () => {
    registerToy()();
    expect(listOverlayTypes().map((t) => t.type)).not.toContain("toy");

    const reply = await new RPCRouter(toyApp()).execute({
      jsonrpc: "2.0",
      id: 1,
      method: "overlay.add",
      params: { type: "toy", props: { size: 1 } },
    });
    expect(reply.content.error?.code).toBe(-32602);
    expect(reply.content.error?.message).toContain(
      "type: unknown overlay type 'toy'; known: arrow3d",
    );
  });

  it("refuses a second registration of one type", () => {
    registerToy();
    expect(() => registerOverlayType(TOY_TYPE)).toThrow(
      "Overlay type 'toy' is already registered",
    );
    expect(() => registerOverlayType({ ...TOY_TYPE, type: "arrow3d" })).toThrow(
      "Overlay type 'arrow3d' is already registered",
    );
  });
});
