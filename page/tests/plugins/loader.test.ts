/**
 * A plugin states the host versions it supports, and reaches the host's
 * shared modules through one global its build externals read — the loader
 * imports the fetched entry as it is, with no source rewriting.
 */

import * as MolvisPlugin from "@molcrafts/molvis-plugin";
import {
  PLUGIN_HOST_GLOBAL,
  PLUGIN_HOST_MODULE_IDS,
  pluginExternals,
} from "@molcrafts/molvis-plugin";
import { describe, expect, it } from "@rstest/core";
import * as React from "react";
import { publishPluginHostModules } from "../../src/plugins/host_shared";
import { checkHostCompatibility } from "../../src/plugins/loader";
import type { PluginManifest } from "../../src/plugins/types";

/** A manifest as fetched: `molvis` may be missing despite the type. */
const manifest = (molvis?: string): PluginManifest =>
  ({
    id: "com.example.demo",
    name: "Demo",
    version: "1.0.0",
    entry: "dist/plugin.js",
    ...(molvis === undefined ? {} : { molvis }),
  }) as PluginManifest;

describe("plugin manifest host range", () => {
  it("accepts a host inside the range on the plugin's interface line", () => {
    expect(() =>
      checkHostCompatibility(manifest("^0.4.0"), "0.4.3"),
    ).not.toThrow();
    expect(() =>
      checkHostCompatibility(manifest(">=0.4.0 <0.5.0"), "0.4.0"),
    ).not.toThrow();
    expect(() =>
      checkHostCompatibility(manifest("^1.2.0"), "1.5.0"),
    ).not.toThrow();
  });

  it("refuses a range that admits the host but starts on an older interface line", () => {
    // The official collection 0.6.0 states >=0.2.0 and was built for the
    // 0.2 interface (bare host imports): it cannot load on 0.4.
    expect(() => checkHostCompatibility(manifest(">=0.2.0"), "0.4.0")).toThrow(
      /built for the molvis 0\.2 plugin interface.*interface 0\.4.*\^0\.4\.0/,
    );
    expect(() => checkHostCompatibility(manifest(">=0.4.0"), "0.5.1")).toThrow(
      /0\.4 plugin interface/,
    );
    expect(() => checkHostCompatibility(manifest(">=1.0.0"), "2.0.0")).toThrow(
      /molvis 1 plugin interface/,
    );
  });

  it("refuses a host outside the range, naming both", () => {
    expect(() => checkHostCompatibility(manifest("^0.5.0"), "0.4.0")).toThrow(
      /requires molvis \^0\.5\.0.*0\.4\.0/,
    );
  });

  it("refuses a manifest without a range or with an invalid one", () => {
    expect(() => checkHostCompatibility(manifest(), "0.4.0")).toThrow(
      /'molvis'/,
    );
    expect(() => checkHostCompatibility(manifest("soon"), "0.4.0")).toThrow(
      /not a valid semver range/,
    );
  });
});

describe("plugin host modules", () => {
  it("names every host module by a var external on the host global", () => {
    for (const id of PLUGIN_HOST_MODULE_IDS) {
      expect(pluginExternals[id]).toBe(
        `var globalThis.${PLUGIN_HOST_GLOBAL}[${JSON.stringify(id)}]`,
      );
    }
  });

  it("publishes a module where its external reads it, with interop", () => {
    publishPluginHostModules({
      react: React,
      "@molcrafts/molvis-plugin": MolvisPlugin,
    });
    const read = (id: "react" | "@molcrafts/molvis-plugin") =>
      new Function(`return ${pluginExternals[id].slice("var ".length)}`)();
    const react = read("react");
    // Named imports read properties; a default import reads `default`.
    expect(react.__esModule).toBe(true);
    expect(react.useState).toBe(React.useState);
    expect(react.default).toBe((React as { default?: unknown }).default);
    const sdk = read("@molcrafts/molvis-plugin");
    expect(sdk.pluginExternals).toBe(pluginExternals);
    // A module without its own default is its own default.
    expect(sdk.default.pluginExternals).toBe(pluginExternals);
  });
});
