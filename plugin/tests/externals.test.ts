import { describe, expect, it } from "@rstest/core";
import {
  PLUGIN_HOST_GLOBAL,
  PLUGIN_HOST_MODULE_IDS,
  pluginExternals,
} from "../src/externals";

describe("PLUGIN_HOST_MODULE_IDS", () => {
  it("externalizes the host inject surface", () => {
    expect(PLUGIN_HOST_MODULE_IDS).toContain("react");
    expect(PLUGIN_HOST_MODULE_IDS).toContain("react-dom");
    expect(PLUGIN_HOST_MODULE_IDS).toContain("@molcrafts/molvis-core/molrs");
    expect(PLUGIN_HOST_MODULE_IDS).toContain("@molcrafts/molvis-stage");
    expect(PLUGIN_HOST_MODULE_IDS).toContain("@molcrafts/molvis-plugin");
    expect(PLUGIN_HOST_MODULE_IDS).toContain("@fluentui/react-components");
  });
});

describe("pluginExternals", () => {
  it("makes each id a var external that reads the module the host installed under it", () => {
    const g = globalThis as Record<string, unknown>;
    const installed = Object.fromEntries(
      PLUGIN_HOST_MODULE_IDS.map((id) => [id, { id }]),
    );
    const previous = g[PLUGIN_HOST_GLOBAL];
    g[PLUGIN_HOST_GLOBAL] = installed;
    try {
      for (const id of PLUGIN_HOST_MODULE_IDS) {
        const external = pluginExternals[id];
        // rspack's `var` type: the rest is the expression the bundle evaluates.
        expect(external.startsWith("var ")).toBe(true);
        const read = new Function(`return ${external.slice(4)};`)();
        expect(read).toBe(installed[id]);
      }
    } finally {
      g[PLUGIN_HOST_GLOBAL] = previous;
    }
  });
});
