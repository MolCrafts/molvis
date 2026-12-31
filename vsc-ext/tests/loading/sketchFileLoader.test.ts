import * as assert from "assert";
import type * as vscode from "vscode";
import { isSketchPath } from "../../src/extension/loading/molecularMatch";
import { SketchFileLoader } from "../../src/extension/loading/sketchFileLoader";
import { tryParseMolV2000 } from "../../src/webview/mol_v2000";
import { sketchPreviewText } from "../../src/webview/sketchPreviewText";

const threshold = 16 * 1024 * 1024;
const cap = 512 * 1024 * 1024;

function molecule(size: number) {
  const bytes = new Uint8Array(size);
  new TextEncoder().encodeInto(
    `oxygen
  MolVis

  1  0  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
M  END
$$$$
`,
    bytes,
  );
  return bytes;
}

function provider(size: number, type = 1) {
  const reads: string[] = [];
  const loader = new SketchFileLoader(
    {
      stat: async () => ({ size, type, mtime: 0, ctime: 0 }),
      readFile: async (uri) => {
        reads.push(uri.fsPath);
        return molecule(size);
      },
    },
    threshold,
    cap,
    {
      read: async (path, start, end) => {
        reads.push(`${path}[${start},${end})`);
        return molecule(end - start);
      },
    },
  );
  return { loader, reads };
}

suite("Sketch file delivery", () => {
  for (const name of ["table.mol", "library.SDF"]) {
    for (const size of [threshold - 1, threshold, threshold + 1]) {
      test(`${name} at ${size} bytes delivers Sketch bytes while Stage keeps its streaming boundary`, async () => {
        const { inferFormatFromFilename, decideIngest } = await import(
          "@molcrafts/molvis-stage/io/formats"
        );
        const format = inferFormatFromFilename(name);
        assert.strictEqual(format, "sdf");
        const uri = { scheme: "file", fsPath: `/${name}` } as vscode.Uri;
        const { loader, reads } = provider(size);
        const loaded = await loader.load(uri, format);
        assert.strictEqual(loaded.filename, name);
        assert.strictEqual(loaded.sketchPrefix, size > threshold);
        assert.strictEqual(
          loaded.payload.byteLength,
          Math.min(size, threshold),
        );
        const text = sketchPreviewText({
          type: "loadFile",
          filename: name,
          format,
          content: loaded.payload,
          sketchPrefix: loaded.sketchPrefix,
        });
        assert.ok(text);
        assert.strictEqual(tryParseMolV2000(text)?.atoms[0].element, "O");
        assert.deepStrictEqual(reads, [
          size < threshold ? uri.fsPath : `${uri.fsPath}[0,${threshold})`,
        ]);
        assert.strictEqual(
          decideIngest(format, size, { hostCanRange: true }).path,
          size < threshold ? "whole-file" : "stream",
        );
      });
    }
  }

  for (const stem of ["POSCAR_relax", "CONTCAR_final", "CHGCAR_sum"]) {
    for (const [suffix, size] of [
      [".mol", threshold - 1],
      [".SDF", threshold],
      [".sdf", threshold + 1],
    ] as const) {
      const name = stem + suffix;
      test(`Sketch opens V2000 ${name} despite its VASP prefix`, async () => {
        const { inferFormatFromFilename } = await import(
          "@molcrafts/molvis-stage/io/formats"
        );
        const uri = { scheme: "file", fsPath: `/${name}` } as vscode.Uri;
        assert.ok(isSketchPath(uri.fsPath));
        const { loader } = provider(size);
        const format = inferFormatFromFilename(name);
        assert.ok(format);
        const loaded = await loader.load(uri, format);
        const text = sketchPreviewText({
          type: "loadFile",
          filename: name,
          content: loaded.payload,
          sketchPrefix: loaded.sketchPrefix,
        });
        assert.ok(text);
        assert.strictEqual(tryParseMolV2000(text)?.atoms[0].element, "O");
      });
    }

    test(`Sketch still refuses extensionless ${stem}`, async () => {
      const { inferFormatFromFilename } = await import(
        "@molcrafts/molvis-stage/io/formats"
      );
      const uri = { scheme: "file", fsPath: `/${stem}` } as vscode.Uri;
      const { loader, reads } = provider(threshold);
      const format = inferFormatFromFilename(stem);
      assert.ok(format);
      await assert.rejects(loader.load(uri, format), /V2000 MOL or SDF/);
      assert.deepStrictEqual(reads, []);
    });
  }

  test("a very large local collection still reads just the prefix", async () => {
    const { loader, reads } = provider(cap * 10);
    const uri = { scheme: "file", fsPath: "/local.sdf" } as vscode.Uri;
    const loaded = await loader.load(uri, "sdf");
    assert.strictEqual(loaded.sketchPrefix, true);
    assert.deepStrictEqual(reads, [`/local.sdf[0,${threshold})`]);
  });

  test("virtual files send packed previews and refuse oversized whole reads", async () => {
    const uri = { scheme: "mem", fsPath: "/remote.sdf" } as vscode.Uri;
    const remote = provider(threshold + 10);
    const loaded = await remote.loader.load(uri, "sdf");
    assert.strictEqual(loaded.sketchPrefix, true);
    assert.strictEqual(loaded.payload.buffer.byteLength, threshold);
    assert.deepStrictEqual(remote.reads, [uri.fsPath]);
    const oversized = provider(cap);
    await assert.rejects(oversized.loader.load(uri, "sdf"), /512 MiB/);
    assert.deepStrictEqual(oversized.reads, []);
  });

  test("unsupported formats and directories explain the limitation before reading", async () => {
    const uri = { scheme: "file", fsPath: "/input" } as vscode.Uri;
    for (const type of [1, 2]) {
      const { loader, reads } = provider(threshold, type);
      await assert.rejects(
        loader.load(uri, type === 1 ? "xyz" : "sdf"),
        /V2000 MOL or SDF/,
      );
      assert.deepStrictEqual(reads, []);
    }
  });
});
