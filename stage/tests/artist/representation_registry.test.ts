import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import {
  BALL_AND_STICK,
  findRepresentation,
  listRepresentations,
  type RepresentationStyle,
  registerRepresentation,
} from "../../src/artist/representation";
import { commands } from "../../src/commands/catalog";
import { ParamError } from "../../src/pipeline/param_schema";

const BUILT_INS = [
  "ball-and-stick",
  "ball-and-tube",
  "tube",
  "metal-tube",
  "wireframe",
  "bubble",
  "spacefill",
  "skeletal",
  "graph",
];

const TOY: RepresentationStyle = {
  ...BALL_AND_STICK,
  id: "toy-dots",
  name: "Toy Dots",
  atomRadiusScale: 0.2,
  showBonds: false,
};

/** Just enough app for `view.set_representation`: it runs one command. */
function fakeApp() {
  const executed: unknown[] = [];
  const app = {
    styleManager: { getRepresentation: () => BALL_AND_STICK },
    commandManager: {
      execute: async (command: unknown) => {
        executed.push(command);
      },
    },
  } as unknown as MolvisApp;
  return { app, executed };
}

describe("representation registry", () => {
  it("lists the built-ins in order through the registry", () => {
    expect(listRepresentations().map((style) => style.id)).toEqual(BUILT_INS);
  });

  it("makes a registered representation findable, listed and selectable", async () => {
    const dispose = registerRepresentation(TOY);
    try {
      expect(findRepresentation("toy-dots").atomRadiusScale).toBe(0.2);
      expect(listRepresentations().map((style) => style.id)).toEqual([
        ...BUILT_INS,
        "toy-dots",
      ]);
      const { app, executed } = fakeApp();
      const result = (await commands.execute("view.set_representation", app, {
        representation: "toy-dots",
      })) as { representation: RepresentationStyle };
      expect(result.representation.id).toBe("toy-dots");
      expect(executed).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  it("forgets a representation once its disposer runs", () => {
    const dispose = registerRepresentation(TOY);
    dispose();
    expect(() => findRepresentation("toy-dots")).toThrow(
      /Unknown representation 'toy-dots'/,
    );
    expect(listRepresentations().map((style) => style.id)).toEqual(BUILT_INS);
    // A second call is harmless and leaves a later registration alone.
    const again = registerRepresentation(TOY);
    dispose();
    expect(findRepresentation("toy-dots").name).toBe("Toy Dots");
    again();
  });

  it("refuses a duplicate id and an invalid descriptor", () => {
    expect(() => registerRepresentation({ ...TOY, id: "spacefill" })).toThrow(
      /already registered/,
    );
    expect(() =>
      registerRepresentation({ ...TOY, atomRadiusScale: -1 }),
    ).toThrow(/atomRadiusScale/);
    expect(() => registerRepresentation({ ...TOY, id: "" })).toThrow(/id/);
    expect(listRepresentations().map((style) => style.id)).toEqual(BUILT_INS);
  });

  it("answers an unknown id with a ParamError listing the registry", async () => {
    const { app, executed } = fakeApp();
    const dispose = registerRepresentation(TOY);
    try {
      const error = await Promise.resolve()
        .then(() =>
          commands.execute("view.set_representation", app, {
            representation: "stick",
          }),
        )
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ParamError);
      expect((error as Error).message).toMatch(
        /representation: must be one of .*ball-and-stick.*toy-dots/,
      );
      expect(executed).toEqual([]);
    } finally {
      dispose();
    }
  });
});
