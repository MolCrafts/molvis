import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { commands } from "../../src/commands/catalog";

/**
 * The Python controller's command bindings are generated from this
 * registry: `npm run gen:python-commands` writes `commands.describeAll()`
 * here, and this test fails while the committed copy is stale.
 */
const BINDINGS = resolve(
  __dirname,
  "../../../python/src/molvis/commands/registry.json",
);

/** The registry as JSON values (what a parse of the file yields). */
function described(): unknown {
  return JSON.parse(JSON.stringify({ commands: commands.describeAll() }));
}

describe("Python command bindings", () => {
  it("are generated from the current registry", () => {
    if (process.env.MOLVIS_WRITE_BINDINGS === "1") {
      writeFileSync(BINDINGS, `${JSON.stringify(described(), null, 2)}\n`);
    }
    // Compared as values: the formatter may re-wrap the committed file.
    expect(JSON.parse(readFileSync(BINDINGS, "utf-8"))).toEqual(described());
  });
});
