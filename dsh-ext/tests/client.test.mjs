import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BINARY_FORMATS, FORMATS } from "../src/formats.mjs";
import { TOOL_NAME } from "../src/tool.mjs";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

// A DSH client entry is a script that hands one factory to the page's module loader.
let loaded;
globalThis.window = {
  __ModuleLoader__: {
    load: (module) => {
      loaded = module;
    },
  },
};
await import("../client/client.js");
const hooks = [
  "createElement",
  "useCallback",
  "useEffect",
  "useRef",
  "useState",
];
const client = loaded.factory((specifier) => {
  assert.equal(specifier, "react", "the client may only ask DSH for React");
  return Object.fromEntries(hooks.map((hook) => [hook, () => {}]));
});

test("is the client half of this package", () => {
  assert.equal(loaded.id, manifest.name);
  assert.equal(manifest.exports["./client"], "./client/client.js");
  assert.equal(manifest.dsh.client.platform, "web");
  assert.match(
    readFileSync(new URL("../cordis.patch.yml", import.meta.url), "utf8"),
    new RegExp(`name: "${manifest.name}"`),
  );
});

test("names the same formats as the Host table", () => {
  assert.deepEqual(client.internals.FORMATS, FORMATS);
  assert.deepEqual(client.internals.BINARY_FORMATS, BINARY_FORMATS);
  const suffixes = Object.values(FORMATS).flat();
  assert.equal(
    new Set(suffixes).size,
    suffixes.length,
    "one suffix names one format",
  );
});

test("reads a format from a resource address", () => {
  const { basenameOf, formatOf } = client.internals;
  assert.equal(
    basenameOf("dsh-resource://file/session/s1/runs/water%20box.PDB"),
    "water box.PDB",
  );
  assert.equal(formatOf("water box.PDB"), "pdb");
  assert.equal(formatOf("run.lammpstrj"), "lammps-dump");
  assert.equal(formatOf("system.data"), "lammps");
  assert.equal(formatOf("POSCAR"), undefined);
  assert.equal(formatOf("notes.txt"), undefined);
});

test("registers one renderer and one tool row through DSH document preview, slots and locale", () => {
  const calls = { locale: [], previews: [], slots: [], waited: [] };
  const ctx = {
    effect: (execute) => {
      execute();
    },
    locale: {
      register: (namespace, copy) => {
        calls.locale.push([namespace, Object.keys(copy)]);
      },
      bind: () => (key) => key,
    },
    documentPreviews: {
      register: (definition) => {
        calls.previews.push(definition);
      },
    },
    slots: {
      inject: (slot, callback) => {
        calls.waited.push(slot);
        callback();
      },
      register: (entry, component) => {
        calls.slots.push([entry, component]);
      },
    },
  };
  client.apply(ctx);

  assert.deepEqual(client.inject, ["slots", "locale", "documentPreviews"]);
  assert.deepEqual(calls.locale, [["molvis", ["en", "zh"]]]);
  assert.equal(calls.previews.length, 1);
  const [definition] = calls.previews;
  assert.equal(definition.id, manifest.name);
  assert.equal(definition.loading, "bytes-complete");
  assert.equal(
    definition.priority,
    undefined,
    "the default band: a product renderer for the same suffix stays selectable",
  );
  assert.deepEqual(
    [...definition.extensions].sort(),
    Object.values(FORMATS).flat().sort(),
  );
  assert.deepEqual(definition.binaryExtensions, ["dcd", "trr", "xtc"]);
  assert.ok(
    definition.binaryExtensions.every((suffix) =>
      definition.extensions.includes(suffix),
    ),
  );
  assert.equal(definition.title(), "title");

  assert.deepEqual(calls.waited, [
    "sidebar.right.tab.document",
    "tool.call.toolview",
  ]);
  const [[entry, component], [toolEntry, toolRow]] = calls.slots;
  assert.deepEqual(entry, {
    name: "sidebar.right.tab.document",
    key: manifest.name,
    locale: "molvis",
  });
  assert.equal(component, client.internals.MolvisDocument);
  assert.deepEqual(toolEntry, {
    name: "tool.call.toolview",
    key: TOOL_NAME,
    locale: "molvis",
  });
  assert.equal(client.internals.TOOL_NAME, TOOL_NAME);
  assert.equal(toolRow, client.internals.MolvisToolRow);
});
