import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { HideSelectionModifier } from "../../src/modifiers/HideSelectionModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { BaseModifier, ModifierCapability } from "../../src/pipeline/modifier";
import { ModifierPipeline, PipelineEvents } from "../../src/pipeline/pipeline";
import type { PipelineContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { NamedSelections } from "../../src/scene/named_selections";

function frame(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array(3));
  atoms.set("y", new Float64Array(3));
  atoms.set("z", new Float64Array(3));
  atoms.set("element", ["C", "O", "N"]);
  frame.set("atoms", atoms);
  return frame;
}

class SpyModifier extends BaseModifier {
  readonly schema = {
    params: {},
    io: { reads: [], writes: [], produces: [] },
  };
  seen: number[] = [];

  constructor() {
    super("spy", "Spy", new Set([ModifierCapability.ConsumesSelection]));
  }

  apply(input: Frame, context: PipelineContext): Frame {
    this.seen = context.currentSelection.getIndices();
    return input;
  }
}

const mockApp = {
  selections: new NamedSelections(),
} as unknown as MolecularObject;

describe("pipeline selection scopes", () => {
  it("selectionScopeId controls consumed selection", async () => {
    const pipeline = new ModifierPipeline();
    pipeline.addSource(new MemoryDataSource(frame()));
    const select = new SelectModifier("select", [1]);
    pipeline.addModifier(select);
    const spy = new SpyModifier();
    pipeline.addModifier(spy);

    expect(pipeline.setSelectionScope(spy.id, select.id)).toBe(true);
    await pipeline.compute(0, mockApp);

    expect(spy.seen).toEqual([1]);
  });

  it("skips a scoped consumer whose scope produced no selection", async () => {
    const pipeline = new ModifierPipeline();
    pipeline.addSource(new MemoryDataSource(frame()));
    const select = new SelectModifier("select", [1]);
    pipeline.addModifier(select);
    const spy = new SpyModifier();
    spy.seen = [-1];
    pipeline.addModifier(spy);
    expect(pipeline.setSelectionScope(spy.id, select.id)).toBe(true);
    select.enabled = false;

    await pipeline.compute(0, mockApp);

    // Not run on "all atoms" by default — not run at all.
    expect(spy.seen).toEqual([-1]);
  });

  it("sourceOwnerId only controls tree ownership", async () => {
    const pipeline = new ModifierPipeline();
    const source = new MemoryDataSource(frame());
    pipeline.addSource(source);
    const spy = new SpyModifier();
    pipeline.addModifier(spy);

    expect(pipeline.setSourceOwner(spy.id, source.id)).toBe(true);
    await pipeline.compute(0, mockApp);

    expect(pipeline.getChildren(source.id).map((m) => m.id)).toEqual([spy.id]);
    expect(spy.seen).toEqual([0, 1, 2]);
  });

  it("runs a consuming transform after its scoped selection producer", async () => {
    const pipeline = new ModifierPipeline();
    pipeline.addSource(new MemoryDataSource(frame()));
    const select = new SelectModifier("select", [1]);
    pipeline.addModifier(select);
    const hide = new HideSelectionModifier();
    pipeline.addModifier(hide);

    expect(pipeline.setSelectionScope(hide.id, select.id)).toBe(true);
    const out = await pipeline.compute(0, mockApp);

    // Select [1] then Hide must leave atoms 0 and 2, not hide everything.
    expect(out.get("atoms").nRows).toBe(2);
    expect([...(out.get("atoms").copy("element") as string[])]).toEqual([
      "C",
      "N",
    ]);
  });
});

describe("pipeline validation failures", () => {
  it("announces a skipped modifier once per distinct failure", async () => {
    const pipeline = new ModifierPipeline();
    pipeline.addSource(new MemoryDataSource(frame()));
    pipeline.addModifier(new ExpressionSelectionModifier("bad", "charge > 0"));
    const announced: string[][] = [];
    pipeline.on(PipelineEvents.MODIFIER_INVALID, ({ errors }) => {
      announced.push(errors);
    });

    await pipeline.compute(0, mockApp);
    await pipeline.compute(0, mockApp);

    expect(announced).toHaveLength(1);
    expect(announced[0].join(" ")).toMatch(/no atom column 'charge'/);
  });
});
