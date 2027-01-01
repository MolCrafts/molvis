import assert from "node:assert/strict";
import { test } from "node:test";
import { FORMATS } from "../src/formats.mjs";
import { formatOf, molvisOpenTool, TOOL_NAME } from "../src/tool.mjs";

test("is a plain DSH tool definition", () => {
  assert.equal(molvisOpenTool.name, TOOL_NAME);
  assert.equal(TOOL_NAME, "molvis_open");
  assert.deepEqual(molvisOpenTool.parameters.required, ["file"]);
  for (const suffix of Object.values(FORMATS).flat())
    assert.ok(molvisOpenTool.description.includes(`.${suffix}`), suffix);
});

test("returns the path for the browser row and tells the model what happened", async () => {
  const value = await molvisOpenTool.execute({ file: " runs/water.PDB " });
  assert.deepEqual(value.meta, { path: "runs/water.PDB", format: "pdb" });
  assert.match(value.text, /runs\/water\.PDB/);
  assert.match(value.text, /not read or checked/);
  assert.deepEqual(molvisOpenTool.output.render({}, value), [
    { type: "text", text: value.text },
  ]);
  assert.equal(molvisOpenTool.output.presentationMeta({}, value), value.meta);
});

test("refuses a missing path and a suffix MolVis cannot read", async () => {
  await assert.rejects(molvisOpenTool.execute({}), /needs a file path/);
  await assert.rejects(molvisOpenTool.execute(null), /needs a file path/);
  await assert.rejects(
    molvisOpenTool.execute({ file: "notes.txt" }),
    /cannot show notes\.txt/,
  );
  await assert.rejects(
    molvisOpenTool.execute({ file: "POSCAR" }),
    /cannot show/,
  );
});

test("reads the format from the last path segment", () => {
  assert.equal(formatOf("/work/a.b/run.lammpstrj"), "lammps-dump");
  assert.equal(formatOf("C:\\data\\cell.cif"), "cif");
  assert.equal(formatOf("dir.xyz/README"), undefined);
});
