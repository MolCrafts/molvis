/**
 * A plugin adds a file format, a writer, a representation and palettes
 * through its API; each lands in the engine's registry under the plugin's
 * namespace and leaves it when the plugin unloads.
 */

import { Frame } from "@molcrafts/molvis-core/molrs";
import {
  BALL_AND_STICK,
  listCategoricalThemes,
  listElementPalettes,
  listOverlayTypes,
  listProjectStates,
  listRepresentations,
  type Molvis,
  type Overlay,
} from "@molcrafts/molvis-stage";
import {
  inferFormatFromFilename,
  listFileFormats,
  SingleFrameReader,
  writableFormats,
} from "@molcrafts/molvis-stage/io";
import { describe, expect, it } from "@rstest/core";
import { createPluginAPI } from "../../src/plugins/api/create_api";

const ids = <T extends { id: string }>(list: readonly T[]) =>
  list.map((item) => item.id);

describe("plugin vocabulary API", () => {
  it("registers a readable, writable format and removes it on unload", () => {
    const { api, disposeAll } = createPluginAPI({} as Molvis, "acme");
    api.formats.registerReader(
      {
        format: "toy",
        label: "Toy",
        description: "A toy format",
        extensions: ["toy"],
        payload: "text",
        streaming: "eager-only",
        ingest: "structure",
      },
      { payload: "text", open: () => new SingleFrameReader(new Frame()) },
    );
    api.formats.registerWriter("toy", { write: () => "toy\n" });

    expect(inferFormatFromFilename("a.toy")).toBe("plugin.acme.toy");
    expect(writableFormats()).toContain("plugin.acme.toy");

    disposeAll();
    expect(listFileFormats().map((d) => d.format)).not.toContain(
      "plugin.acme.toy",
    );
    expect(writableFormats()).not.toContain("plugin.acme.toy");
  });

  it("registers a representation and palettes under the plugin namespace", () => {
    const { api, disposeAll } = createPluginAPI({} as Molvis, "acme");
    api.representations.register({ ...BALL_AND_STICK, id: "fat", name: "Fat" });
    api.palettes.registerElementPalette({
      id: "red",
      label: "All red",
      colors: {},
      fallback: "#ff0000",
    });
    api.palettes.registerCategoricalTheme({
      id: "duo",
      label: "Duo",
      colors: ["#000000", "#ffffff"],
    });

    expect(ids(listRepresentations())).toContain("plugin.acme.fat");
    expect(ids(listElementPalettes())).toContain("plugin.acme.red");
    expect(ids(listCategoricalThemes())).toContain("plugin.acme.duo");

    disposeAll();
    expect(ids(listRepresentations())).not.toContain("plugin.acme.fat");
    expect(ids(listElementPalettes())).not.toContain("plugin.acme.red");
    expect(ids(listCategoricalThemes())).not.toContain("plugin.acme.duo");
  });

  it("registers an overlay type under the plugin namespace", () => {
    const { api, disposeAll } = createPluginAPI({} as Molvis, "acme");
    api.overlays.registerType({
      type: "ring",
      params: {},
      create: () => ({}) as Overlay,
    });
    const types = () => listOverlayTypes().map((d) => d.type);
    expect(types()).toContain("plugin.acme.ring");
    disposeAll();
    expect(types()).not.toContain("plugin.acme.ring");
  });

  it("keeps the plugin's project state under its namespace", () => {
    const { api, disposeAll } = createPluginAPI({} as Molvis, "acme");
    api.project.register({ id: "notes", save: () => "n", restore: () => {} });
    const ids = () => listProjectStates().map((p) => p.id);
    expect(ids()).toContain("plugin.acme.notes");
    disposeAll();
    expect(ids()).not.toContain("plugin.acme.notes");
  });
});
