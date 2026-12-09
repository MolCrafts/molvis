import type { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { COLOR_OVERRIDE_R } from "../../src/color_override_keys";
import { ColorByPropertyModifier } from "../../src/modifiers/ColorByPropertyModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import {
  FileDataSource,
  MemoryDataSource,
} from "../../src/pipeline/data_source";
import { BaseModifier, ModifierCapability } from "../../src/pipeline/modifier";
import type { ModifierSchema } from "../../src/pipeline/param_schema";
import type { PipelineContext } from "../../src/pipeline/types";
import { SelectionMask } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { Trajectory } from "../../src/system/trajectory";
import { chain, services } from "../scene/scene_fixture";

/** Writes a `tag` column of `value`, counting its runs. */
class Tagger extends BaseModifier {
  runs = 0;
  value = 1;
  readonly schema: ModifierSchema = {
    params: { value: { kind: "number", label: "Value", default: 1 } },
    io: { reads: [], writes: ["atoms.tag"], produces: ["atom-property"] },
  };

  constructor(id: string, ...extra: ModifierCapability[]) {
    super(
      id,
      `Tagger ${id}`,
      new Set([ModifierCapability.TransformsData, ...extra]),
    );
  }

  apply(input: Frame): Frame {
    this.runs += 1;
    const n = input.get("atoms").nRows;
    // A fresh frame: never write into the input.
    const out = input.subset(
      "atoms",
      Uint32Array.from({ length: n }, (_, i) => i),
    );
    out.get("atoms").set("tag", new Float64Array(n).fill(this.value));
    return out;
  }
}

/** Selects atoms whose index is below `below`, counting its runs. */
class Picker extends BaseModifier {
  runs = 0;
  below = 2;
  readonly schema: ModifierSchema = {
    params: { below: { kind: "number", label: "Below", default: 2 } },
    io: { reads: [], writes: [], produces: ["selection"] },
  };

  constructor(id: string) {
    super(id, `Picker ${id}`, new Set([ModifierCapability.ProducesSelection]));
  }

  apply(input: Frame, context: PipelineContext): Frame {
    this.runs += 1;
    const n = input.get("atoms").nRows;
    context.currentSelection = SelectionMask.fromIndices(
      n,
      Array.from({ length: Math.min(n, this.below) }, (_, i) => i),
    );
    return input;
  }
}

async function object(): Promise<MolecularObject> {
  const scene = new MolecularScene(services());
  return scene.load("m", new MemoryDataSource(chain(6)));
}

describe("pipeline step cache", () => {
  it("reruns only the step whose parameter changed and what follows it", async () => {
    const m = await object();
    const first = new Tagger("first");
    const last = new Tagger("last");
    m.pipeline.addModifier(first);
    m.pipeline.addModifier(last);
    await m.render();
    expect([first.runs, last.runs]).toEqual([1, 1]);

    last.setParams({ value: 5 });
    const { frame } = await m.render();
    expect([first.runs, last.runs]).toEqual([1, 2]);
    expect(Array.from(frame.get("atoms").copy("tag") as Float64Array)).toEqual(
      Array(6).fill(5),
    );

    first.setParams({ value: 3 });
    await m.render();
    expect([first.runs, last.runs]).toEqual([2, 3]);
  });

  it("reruns nothing when nothing changed", async () => {
    const m = await object();
    const tagger = new Tagger("t");
    m.pipeline.addModifier(tagger);
    await m.render();
    await m.render();
    expect(tagger.runs).toBe(1);
  });

  it("reruns every step for another frame", async () => {
    const scene = new MolecularScene(services());
    const m = await scene.load(
      "m",
      new FileDataSource(new Trajectory([chain(6), chain(6)])),
    );
    const tagger = new Tagger("t");
    m.pipeline.addModifier(tagger);
    await m.render();
    m.system.trajectory.seek(1);
    await m.render();
    expect(tagger.runs).toBe(2);
  });

  it("does not rerun a step a selection it ignores changed upstream", async () => {
    const m = await object();
    const picker = new Picker("p");
    const tagger = new Tagger("t");
    m.pipeline.addModifier(picker);
    m.pipeline.addModifier(tagger);
    await m.render();
    picker.setParams({ below: 4 });
    await m.render();
    expect([picker.runs, tagger.runs]).toEqual([2, 1]);
  });

  it("reruns a step scoped to a selection when that selection changes", async () => {
    const m = await object();
    const picker = new Picker("p");
    const tagger = new Tagger("t", ModifierCapability.ConsumesSelection);
    m.pipeline.addModifier(picker);
    m.pipeline.addModifier(tagger);
    expect(m.pipeline.setSelectionScope(tagger.id, picker.id)).toBe(true);
    await m.render();
    picker.setParams({ below: 4 });
    await m.render();
    expect([picker.runs, tagger.runs]).toEqual([2, 2]);
  });

  it("reruns a step that was disabled and enabled again only if its input moved", async () => {
    const m = await object();
    const first = new Tagger("first");
    const last = new Tagger("last");
    m.pipeline.addModifier(first);
    m.pipeline.addModifier(last);
    await m.render();
    first.enabled = false;
    await m.render();
    expect([first.runs, last.runs]).toEqual([1, 2]);
    first.enabled = true;
    await m.render();
    expect([first.runs, last.runs]).toEqual([1, 3]);
  });

  it("reruns a selection that names another one when that one changes", async () => {
    const m = await object();
    const a = new ExpressionSelectionModifier("a", "x < 2", "near");
    const b = new ExpressionSelectionModifier("b", "$near and x > 0", "tail");
    m.pipeline.addModifier(a);
    m.pipeline.addModifier(b);
    const tail = async () => {
      const { context } = await m.render();
      return context.outputs.selections.get("tail")?.getIndices();
    };
    expect(await tail()).toEqual([1]);
    a.setParams({ expression: "x < 5" });
    expect(await tail()).toEqual([1, 2, 3]);
  });

  it("recolors by category when the categorical theme changes", async () => {
    const scene = new MolecularScene(services());
    const frame = chain(2);
    frame.get("atoms").set("kind", new Float64Array([0, 1]));
    const m = await scene.load("m", new MemoryDataSource(frame));
    const color = new ColorByPropertyModifier("color");
    color.setParams({ columnName: "kind", categorical: true });
    m.pipeline.addModifier(color);
    const red = async () => {
      const { frame } = await m.render();
      return Array.from(
        frame.get("atoms").view(COLOR_OVERRIDE_R) as Float64Array,
      );
    };
    m.services.styleManager.setCategoricalTheme("tab10");
    const tab10 = await red();
    m.services.styleManager.setCategoricalTheme("ovito");
    expect(await red()).not.toEqual(tab10);
  });
});
