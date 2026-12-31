/**
 * Sketch Quick look MOL V2000 peek parser (no VS Code host).
 */

import * as assert from "assert";
import { tryParseMolV2000 } from "../../src/webview/mol_v2000";

const WATER = `water
  MolVis

  3  2  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
    0.9600    0.0000    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
   -0.2400    0.9300    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
  1  3  1  0  0  0  0
M  END
`;

suite("tryParseMolV2000", () => {
  test("parses a tiny water MOL block", () => {
    const data = tryParseMolV2000(WATER);
    assert.ok(data);
    assert.strictEqual(data?.atoms.length, 3);
    assert.strictEqual(data?.bonds.length, 2);
    assert.strictEqual(data?.atoms[0]?.element, "O");
    assert.strictEqual(data?.bonds[0]?.i, 0);
    assert.strictEqual(data?.bonds[0]?.j, 1);
  });

  test("returns null for non-MOL text", () => {
    assert.strictEqual(tryParseMolV2000("not a molecule"), null);
  });
});

suite("Sketch V2000 connection tables", () => {
  test("reads adjacent counts, directed endpoints and signed coordinate fields", () => {
    const otherAtoms = "    0.0000    0.0000    0.0000 C   0  0\n".repeat(100);
    const chain = Array.from(
      { length: 99 },
      (_, i) =>
        `${String(i + 1).padStart(3)}${String(i + 2).padStart(3)}  1  0  0  0  0`,
    );
    const data = tryParseMolV2000(`chain
  MolVis

101100  0  0  0  0  0  0  0  0999 V2000
${otherAtoms}-1234.5678-2345.6789-3456.7890 Cl  0  5
${chain.join("\n")}
101100  1  6  0  0  0
M  END`);
    assert.ok(data);
    assert.strictEqual(data.atoms.length, 101);
    assert.strictEqual(data.bonds.length, 100);
    assert.deepStrictEqual(data.atoms[100], {
      x: -1234.5678,
      y: -2345.6789,
      element: "Cl",
      charge: -1,
    });
    assert.deepStrictEqual(data.bonds[98], { i: 98, j: 99, order: 1 });
    assert.deepStrictEqual(data.bonds[99], {
      i: 100,
      j: 99,
      order: 1,
      stereo: "down",
    });
  });

  test("keeps atom charge codes, wedge direction and multiple bond orders", () => {
    const mol = WATER.replace("O   0  0", "N   0  3")
      .replace("H   0  0", "O   0  6")
      .replace("  1  2  1  0", "  2  1  1  1")
      .replace("  1  3  1  0", "  1  3  2  0");
    const data = tryParseMolV2000(mol.replaceAll("\n", "\r\n"));
    assert.ok(data);
    assert.deepStrictEqual(
      data.atoms.map((a) => a.charge ?? 0),
      [1, -2, 0],
    );
    assert.deepStrictEqual(data.bonds, [
      { i: 1, j: 0, order: 1, stereo: "up" },
      { i: 0, j: 2, order: 2 },
    ]);
    assert.strictEqual(
      tryParseMolV2000(mol.replace("  1  3  2", "  1  3  3"))?.bonds[1].order,
      3,
    );
  });

  test("M  CHG records supersede the atom block and stop at the first SDF record", () => {
    const sdf = WATER.replace("O   0  0", "O   0  5").replace(
      "M  END",
      () => `M  CHG  1   2   1
M  CHG  1   3  -1
M  END
> <comment>
M  CHG  1   1  -3

$$$$`,
    );
    const data = tryParseMolV2000(sdf + WATER);
    assert.ok(data);
    assert.deepStrictEqual(
      data.atoms.map((a) => a.charge ?? 0),
      [0, 1, -1],
    );
    assert.strictEqual(
      tryParseMolV2000(sdf.replace("2   1\nM  CHG", "4   1\nM  CHG")),
      null,
    );
    assert.strictEqual(tryParseMolV2000(sdf.replace("CHG  1", "CHG  2")), null);
    assert.strictEqual(tryParseMolV2000(`other\n$$$$\n${WATER}`), null);
  });

  test("rejects the whole table for invalid or unsupported bonds", () => {
    for (const bond of [
      "  1  3",
      "  1  3     1  0  0  0",
      "  1  3  x  0",
      "  1  3  0  0",
      "  1  3  4  0",
      "  1  3  8  0",
      "  1  31.5  0",
      "  0  3  1  0",
      "  1  4  1  0",
      "  3  3  1  0",
      "  2  1  2  0",
      "  1  3  2  1",
      "  1  3  1  4",
      "  1  3  1  x",
      "  1  3  1  0  0  0  0  1",
    ]) {
      assert.strictEqual(
        tryParseMolV2000(WATER.replace("  1  3  1  0  0  0  0", bond)),
        null,
        bond,
      );
    }
  });

  test("retains support for compact whitespace-delimited files", () => {
    const data = tryParseMolV2000(
      "test\n\n\n2 1 V2000\n0 0 0 C\n1 -1 0 O\n1 2 2\nM  END",
    );
    assert.ok(data);
    assert.deepStrictEqual(data.bonds, [{ i: 0, j: 1, order: 2 }]);
    const large = tryParseMolV2000(
      `test\n\n\n101 1 V2000\n${"0 0 0 C\n".repeat(101)}100 101 1\nM  END`,
    );
    assert.deepStrictEqual(large?.bonds, [{ i: 99, j: 100, order: 1 }]);
  });
});

suite("V2000 record boundaries", () => {
  const withBond = (row: string) => WATER.replace("  1  3  1  0  0  0  0", row);

  test("takes the version from the counts line even with numeric titles or comments", () => {
    const expected = tryParseMolV2000(WATER);
    assert.ok(expected);
    for (const header of ["123 V2000", "123 V3000 export"]) {
      for (const mol of [
        WATER.replace("water", header),
        WATER.replace("MolVis\n\n", `MolVis\n${header}\n`),
      ]) {
        assert.deepStrictEqual(tryParseMolV2000(mol), expected, header);
        assert.strictEqual(
          tryParseMolV2000(mol.replace("999 V2000", "999 V3000")),
          null,
        );
      }
    }
  });

  test("keeps compact bonds across one-, two- and three-digit endpoints", () => {
    const atoms = "0 0 0 C\n".repeat(101);
    for (const end of [9, 10, 99, 101]) {
      for (const [order, stereo] of [
        [2, 0],
        [1, 6],
      ]) {
        const bond = `100 ${end} ${order} ${stereo} 0 0 0`;
        const mol = `test\n\n\n101 1 V2000\n${atoms}${bond}\nM  END`;
        assert.deepStrictEqual(
          tryParseMolV2000(mol)?.bonds,
          [{ i: 99, j: end - 1, order, ...(stereo ? { stereo: "down" } : {}) }],
          bond,
        );
      }
    }
  });

  function assertInvalidBond(row: string) {
    const errors: string[] = [];
    const data = tryParseMolV2000(withBond(row), (error) => errors.push(error));
    assert.strictEqual(data, null, row);
    assert.match(errors.join(" "), /bond/i, row);
  }

  test("never splits unsupported order or stereo digits into the next column", () => {
    for (const code of [10, 11, 16]) {
      assertInvalidBond(`  1  3 ${code}  0`);
      assertInvalidBond(`  1  3  ${code}  0`);
      assertInvalidBond(`  1  3  1 ${code}  0`);
      assertInvalidBond(`  1  3  1  ${code}  0`);
    }
  });

  test("accepts the signed V2000 non-reacting center flag without changing the bond", () => {
    for (const flag of ["  0", " -1"]) {
      const data = tryParseMolV2000(withBond(`  1  3  1  6  0  0${flag}`));
      assert.deepStrictEqual(data?.bonds[1], {
        i: 0,
        j: 2,
        order: 1,
        stereo: "down",
      });
    }
  });

  test("rejects out-of-range topology and reacting center codes", () => {
    assertInvalidBond("  1  3  1  0  0  9  0");
    assertInvalidBond("  1  3  1  0  0  0 99");
    assertInvalidBond("  1  3  1  0  0  0 -2");
  });

  test("keeps a missing order invalid when later columns are malformed", () => {
    for (const stereo of ["  1", "  6"]) {
      for (const tail of ["  0  0  0", "  0  0 0", "  0  0100"]) {
        assertInvalidBond(`  1  3   ${stereo}${tail}`);
      }
    }
  });

  test("checks full-width topology and reacting center fields in their original columns", () => {
    const row = (unused: string, topology: string, center: string) =>
      `  1  3  1  6${unused}${topology}${center}`;
    for (const unused of ["  0", "   "]) {
      const valid = tryParseMolV2000(withBond(row(unused, "  2", " 13")));
      assert.deepStrictEqual(valid?.bonds[1], {
        i: 0,
        j: 2,
        order: 1,
        stereo: "down",
      });
      for (const code of ["100", "999"]) {
        assertInvalidBond(row(unused, code, "  0"));
        assertInvalidBond(row(unused, "   ", code));
      }
    }
  });
});
