import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { ModifierRegistry } from "../../src/pipeline/modifier_registry";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { addArgon, fakeApp, modifiers, v3Project } from "./project_fixture";

ModifierRegistry.initialize();

afterEach(() => {
  rstest.restoreAllMocks();
});

/** Run `body` with the Slice entry shown under another display name. */
async function withSliceRenamed(body: () => Promise<void>): Promise<void> {
  const entry = ModifierRegistry.byType("slice");
  if (!entry) throw new Error("slice is registered");
  ModifierRegistry.register({ ...entry, name: "Slab" });
  try {
    await body();
  } finally {
    ModifierRegistry.register(entry);
  }
}

describe("project modifier types", () => {
  it("saves each modifier's type id", async () => {
    const { app } = fakeApp();
    addArgon(app);
    const slice = new SliceModifier("cut");
    slice.highlightColor = "#ff0000";
    app.modifierPipeline.addModifier(slice, { attachDraw: false });
    const project = await serializeProject(app);
    expect(project.format).toBe("molvis.project/v3");
    expect(project.objects[0].pipeline.map((e) => e.type)).toEqual([
      "data-source",
      "slice",
    ]);
    const saved = project.objects[0].pipeline[1];
    expect(saved.name).toBe("Slice");
    expect(saved.highlightColor).toBe("#ff0000");
    expect(saved.params).toEqual(slice.params());
  });

  it("restores by type when the display name has changed", async () => {
    await withSliceRenamed(async () => {
      const { app } = fakeApp();
      await hydrateProject(
        app,
        v3Project([
          {
            id: "cut",
            type: "slice",
            enabled: false,
            selection_scope_id: null,
            source_owner_id: null,
            params: { offset: 3 },
          },
        ]),
      );
      expect(modifiers(app)).toHaveLength(1);
      expect(modifiers(app)[0]).toBeInstanceOf(SliceModifier);
      expect((modifiers(app)[0] as SliceModifier).offset).toBe(3);
      expect(modifiers(app)[0].enabled).toBe(false);
    });
  });

  it("rebuilds a manual canvas selection", async () => {
    const { app } = fakeApp();
    addArgon(app);
    app.modifierPipeline.addModifier(new SelectModifier("Alpha", [0], "add"), {
      attachDraw: false,
    });
    const saved = await serializeProject(app);
    const { app: fresh } = fakeApp();
    await hydrateProject(fresh, JSON.parse(JSON.stringify(saved)));
    const select = modifiers(fresh)[0] as SelectModifier;
    expect(select).toBeInstanceOf(SelectModifier);
    expect(select.selectionSource).toEqual([0]);
    expect(select.mode).toBe("add");
  });

  it("skips an unknown type with a warning naming it", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp();
    await hydrateProject(
      app,
      v3Project([
        {
          id: "r",
          type: "remote",
          version: 1,
          name: "my function",
          enabled: true,
          selection_scope_id: null,
          source_owner_id: null,
        },
      ]),
    );
    expect(modifiers(app)).toHaveLength(0);
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /no modifier type "remote".*my function/,
    );
  });
});
