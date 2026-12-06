import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { MolecularSurfaceModifier } from "../../src/modifiers/MolecularSurfaceModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { ModifierRegistry } from "../../src/pipeline/modifier_registry";
import type { ModifierSchema } from "../../src/pipeline/param_schema";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { argonFrame, emptyProject, fakeApp } from "./project_fixture";

ModifierRegistry.initialize();

afterEach(() => {
  rstest.restoreAllMocks();
});

function v3(pipeline: unknown[]) {
  return { ...emptyProject(pipeline), format: "molvis.project/v3", version: 3 };
}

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
  it("saves each modifier's type id and parameter version", async () => {
    const { app, entries } = fakeApp();
    entries.push(new MemoryDataSource(argonFrame(), { filename: "ar" }));
    const slice = new SliceModifier("cut");
    slice.highlightColor = "#ff0000";
    entries.push(slice);
    const project = await serializeProject(app);
    expect(project.format).toBe("molvis.project/v3");
    expect(project.pipeline.map((e) => e.type)).toEqual([
      "data-source",
      "slice",
    ]);
    const saved = project.pipeline[1];
    expect(saved.version).toBe(1);
    expect(saved.name).toBe("Slice");
    expect(saved.highlightColor).toBe("#ff0000");
    expect(saved.params).toEqual(slice.params());
  });

  it("restores by type when the display name has changed", async () => {
    await withSliceRenamed(async () => {
      const { app, added } = fakeApp();
      await hydrateProject(
        app,
        v3([
          {
            id: "cut",
            type: "slice",
            version: 1,
            enabled: false,
            selection_scope_id: null,
            source_owner_id: null,
            params: { offset: 3 },
          },
        ]),
      );
      expect(added).toHaveLength(1);
      expect(added[0]).toBeInstanceOf(SliceModifier);
      expect((added[0] as SliceModifier).offset).toBe(3);
      expect(added[0].enabled).toBe(false);
    });
  });

  it("upgrades a v2 file's display names through the names of that release", async () => {
    // A v2 file named its modifiers by display name. The table of v2 names
    // keeps it loading after a rename.
    await withSliceRenamed(async () => {
      const { app, added } = fakeApp();
      await hydrateProject(
        app,
        emptyProject([
          {
            id: "cut",
            type: "Slice",
            enabled: true,
            selection_scope_id: null,
            source_owner_id: null,
            params: { offset: 2, highlightColor: "#00ff00" },
          },
        ]),
      );
      expect(added[0]).toBeInstanceOf(SliceModifier);
      expect((added[0] as SliceModifier).offset).toBe(2);
      expect(added[0].highlightColor).toBe("#00ff00");
    });
  });

  it("gives a v2 legacy surface name without parameters its preset", async () => {
    const { app, added } = fakeApp();
    await hydrateProject(
      app,
      emptyProject([
        {
          id: "s",
          type: "Construct surface mesh",
          enabled: true,
          selection_scope_id: null,
          source_owner_id: null,
        },
      ]),
    );
    const surface = added[0] as MolecularSurfaceModifier;
    expect(surface).toBeInstanceOf(MolecularSurfaceModifier);
    expect(surface.algorithm).toBe("gaussian");
    expect(surface.gaussianParams.sigma).toBeCloseTo(1.2, 6);
  });

  it("rebuilds a manual canvas selection", async () => {
    const { app, entries, added } = fakeApp();
    entries.push(new MemoryDataSource(argonFrame(), { filename: "ar" }));
    entries.push(new SelectModifier("Alpha", [0], "add"));
    const saved = await serializeProject(app);
    const { app: fresh, added: rebuilt } = fakeApp();
    await hydrateProject(fresh, JSON.parse(JSON.stringify(saved)));
    expect(added).toHaveLength(0);
    const select = rebuilt[0] as SelectModifier;
    expect(select).toBeInstanceOf(SelectModifier);
    expect(select.selectionSource).toEqual([0]);
    expect(select.mode).toBe("add");
  });

  it("migrates parameters saved at an older schema version", async () => {
    const schema: ModifierSchema = {
      ...new SliceModifier().schema,
      // v1 → v2: `depth` became `offset`.
      migrations: [({ depth, ...rest }) => ({ ...rest, offset: depth })],
    };
    class SliceV2 extends SliceModifier {
      static readonly TYPE = "slice-v2";
      override readonly schema = schema;
    }
    ModifierRegistry.register({
      type: SliceV2.TYPE,
      name: "Slice v2",
      category: "Modification",
      factory: () => new SliceV2("v2"),
    });
    try {
      const { app, added } = fakeApp();
      await hydrateProject(
        app,
        v3([
          {
            id: "old",
            type: "slice-v2",
            version: 1,
            enabled: true,
            selection_scope_id: null,
            source_owner_id: null,
            params: { depth: 6 },
          },
        ]),
      );
      expect((added[0] as SliceV2).offset).toBe(6);
    } finally {
      ModifierRegistry.unregister(SliceV2.TYPE);
    }
  });

  it("skips an unknown type with a warning naming it", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app, added } = fakeApp();
    await hydrateProject(
      app,
      v3([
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
    expect(added).toHaveLength(0);
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /no modifier type "remote".*my function/,
    );
  });

  it("refuses a malformed version before touching the scene", async () => {
    const { app } = fakeApp();
    const clear = rstest.spyOn(app.modifierPipeline, "clear");
    await expect(
      hydrateProject(
        app,
        v3([
          {
            id: "cut",
            type: "slice",
            version: 0,
            enabled: true,
            selection_scope_id: null,
            source_owner_id: null,
          },
        ]),
      ),
    ).rejects.toThrow(/pipeline\[0\]\.version/);
    expect(clear).not.toHaveBeenCalled();
  });
});
