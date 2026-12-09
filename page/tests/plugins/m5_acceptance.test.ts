/**
 * M5 acceptance: one third-party plugin adds a file format, a representation
 * and a modifier, and each is usable through the paths every host shares —
 * the browser page, the VS Code page panel (which loads `molvis.plugins` into
 * the same page) and the Python app (which passes `plugins=` to that page and
 * drives the pipeline over RPC).
 */

import { Frame } from "@molcrafts/molvis-core/molrs";
import {
  ModifierCapability,
  type PluginAPI,
  SingleFrameReader,
} from "@molcrafts/molvis-plugin";
import {
  BALL_AND_STICK,
  BaseModifier,
  commands,
  findRepresentation,
  ModifierPipeline,
  type ModifierSchema,
  type Molvis,
} from "@molcrafts/molvis-stage";
import { readFrames } from "@molcrafts/molvis-stage/io";
import { describe, expect, it } from "@rstest/core";
import { createPluginAPI } from "../../src/plugins/api/create_api";

/** `El x y z` per line. */
function readToy(text: string): Frame {
  const rows = text
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set(
    "element",
    rows.map((r) => r[0]),
  );
  for (const [i, axis] of ["x", "y", "z"].entries()) {
    atoms.set(
      axis,
      Float64Array.from(rows, (r) => Number(r[i + 1])),
    );
  }
  return frame;
}

class Height extends BaseModifier {
  readonly schema: ModifierSchema = {
    params: {},
    io: {
      reads: ["atoms"],
      writes: ["atoms.height"],
      produces: ["atom-property"],
    },
  };

  constructor() {
    super("height", "Height", new Set([ModifierCapability.TransformsData]));
  }

  apply(input: Frame): Frame {
    const n = input.get("atoms").nRows;
    const out = input.subset(
      "atoms",
      Uint32Array.from({ length: n }, (_, i) => i),
    );
    out.get("atoms").set("height", out.get("atoms").copy("z") as Float64Array);
    return out;
  }
}

/** The plugin's module, as the loader imports it. */
const acmePlugin = {
  activate(api: PluginAPI) {
    api.formats.registerReader(
      {
        format: "toy",
        label: "Toy",
        description: "Element and coordinates per line",
        extensions: ["toy"],
        payload: "text",
        streaming: "eager-only",
        ingest: "structure",
      },
      {
        payload: "text",
        open: (text) => new SingleFrameReader(readToy(text as string)),
      },
    );
    api.representations.register({ ...BALL_AND_STICK, id: "fat", name: "Fat" });
    api.modifiers.register("height", "Analysis", () => new Height());
  },
};

describe("M5 acceptance: a third-party plugin", () => {
  it("adds a format, a representation and a modifier the hosts can use", async () => {
    const pipeline = new ModifierPipeline();
    const app = {
      modifierPipeline: pipeline,
      editPipeline: async (edit: (p: ModifierPipeline) => unknown) => {
        await edit(pipeline);
      },
      applyPipeline: async () => {},
    } as unknown as Molvis;
    const { api, disposeAll } = createPluginAPI(app, "acme");
    await acmePlugin.activate(api as unknown as PluginAPI);

    // The format opens a file by its extension.
    const [frame] = readFrames("C 0 0 1.5\nO 0 0 2.5\n", "water.toy");
    expect([...(frame.get("atoms").copy("z") as Float64Array)]).toEqual([
      1.5, 2.5,
    ]);

    // The representation is a choice the artist can draw with.
    expect(findRepresentation("plugin.acme.fat").name).toBe("Fat");

    // The modifier is added by name over RPC, as Python's add_modifier does.
    const reply = (await commands.execute("pipeline.add_modifier", app, {
      name: "plugin.acme.height",
    })) as { id: string };
    const step = pipeline.getEntries().find((e) => e.id === reply.id);
    expect(step).toBeDefined();
    const out = await (step as BaseModifier).apply(frame, {} as never);
    expect([...(out.get("atoms").copy("height") as Float64Array)]).toEqual([
      1.5, 2.5,
    ]);

    disposeAll();
    expect(() => readFrames("C 0 0 0\n", "a.toy")).toThrow();
    expect(() => findRepresentation("plugin.acme.fat")).toThrow();
  });
});
