import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import {
  type DataSource,
  FileDataSource,
  type SourceReference,
} from "../../src/pipeline/data_source";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { Trajectory } from "../../src/system/trajectory";
import { argonFrame, fakeApp } from "./project_fixture";

afterEach(() => {
  rstest.restoreAllMocks();
});

const XYZ = "2\nargon pair\nAr 0 0 0\nAr 3 0 0\n";
const URL_REF: SourceReference = {
  kind: "url",
  location: "https://example.org/ar2.xyz",
  format: "xyz",
};

function referencedScene(reference: SourceReference) {
  const fixture = fakeApp();
  const source = new FileDataSource(
    new Trajectory([argonFrame(), argonFrame()]),
    { filename: "ar2.xyz", sourceType: "file", reference },
  );
  fixture.app.modifierPipeline.addSource(source);
  return { ...fixture, source };
}

function sourceOf(project: {
  objects: { pipeline: { dataSource?: unknown }[] }[];
}) {
  return project.objects[0].pipeline[0].dataSource as {
    frames: unknown[];
    reference?: SourceReference;
  };
}

function loadedSource(app: ReturnType<typeof fakeApp>["app"]): DataSource {
  return app.modifierPipeline.sources()[0] as DataSource;
}

describe("project source references", () => {
  it("saves a source it can read again by reference, without its frames", async () => {
    const { app } = referencedScene(URL_REF);
    const saved = sourceOf(await serializeProject(app));
    expect(saved.reference).toEqual(URL_REF);
    expect(saved.frames).toEqual([]);
  });

  it("embeds the frames as well when asked", async () => {
    const { app } = referencedScene(URL_REF);
    const saved = sourceOf(await serializeProject(app, { embed: true }));
    expect(saved.reference).toEqual(URL_REF);
    expect(saved.frames).toHaveLength(2);
  });

  it("reads a URL reference back on load, keeping the reference", async () => {
    const { app } = referencedScene(URL_REF);
    const project = JSON.parse(JSON.stringify(await serializeProject(app)));
    const fetch = rstest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(XYZ));

    const { app: loaded } = fakeApp();
    await hydrateProject(loaded, project);
    expect(fetch).toHaveBeenCalledWith(URL_REF.location);
    const source = loadedSource(loaded);
    expect(source.reference).toEqual(URL_REF);
    await source.preload(0);
    expect(source.cachedFrame.get("atoms").nRows).toBe(2);
  });

  it("asks the host to read a path reference", async () => {
    const ref: SourceReference = {
      kind: "path",
      location: "/data/ar2.xyz",
      format: "xyz",
    };
    const { app } = referencedScene(ref);
    const project = JSON.parse(JSON.stringify(await serializeProject(app)));
    const asked: SourceReference[] = [];
    const { app: loaded } = fakeApp();
    await hydrateProject(loaded, project, {
      readSource: async (wanted) => {
        asked.push(wanted);
        return new TextEncoder().encode(XYZ);
      },
    });
    expect(asked).toEqual([ref]);
    expect(loadedSource(loaded).frameCount).toBe(1);
  });

  it("names every source it cannot read before touching the scene", async () => {
    const { app } = referencedScene({
      kind: "path",
      location: "/data/ar2.xyz",
      format: "xyz",
    });
    const project = JSON.parse(JSON.stringify(await serializeProject(app)));
    const { app: loaded } = fakeApp();
    const stale = loaded.objects.create("Stale");
    await expect(hydrateProject(loaded, project)).rejects.toThrow(/ar2\.xyz/);
    expect(loaded.objects.get(stale.id)).toBe(stale);
  });

  it("embeds a source whose data was edited since it was read", async () => {
    const { app, source } = referencedScene(URL_REF);
    // As System.updateCurrentFrame does when an edit is committed.
    source.trajectory.replaceFrame(0, argonFrame());
    expect(source.reference).toBeNull();
    const saved = sourceOf(await serializeProject(app));
    expect(saved.reference).toBeUndefined();
    expect(saved.frames).toHaveLength(2);
  });

  it("refuses a malformed reference", async () => {
    const { app } = referencedScene(URL_REF);
    const project = JSON.parse(JSON.stringify(await serializeProject(app)));
    sourceOf(project).reference = {
      kind: "ftp",
      location: "x",
      format: "xyz",
    } as never;
    await expect(hydrateProject(fakeApp().app, project)).rejects.toThrow(
      /reference\.kind/,
    );
  });
});
