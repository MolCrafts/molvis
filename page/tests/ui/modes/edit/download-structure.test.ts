import type { Frame } from "@molcrafts/molvis-stage";
import { describe, expect, it } from "@rstest/core";
import {
  downloadStructure,
  SOURCES,
} from "../../../../src/ui/modes/edit/download-structure";

// First backbone atoms of crambin (1CRN).
const PDB = `ATOM      1  N   THR A   1      17.047  14.099  27.315  1.00 13.79           N
ATOM      2  CA  THR A   1      16.967  12.784  27.428  1.00 10.80           C
ATOM      3  C   THR A   1      15.685  12.755  26.567  1.00  9.19           C
END
`;

const MMCIF = `data_model
_cell.length_a 40
_cell.length_b 40
_cell.length_c 40
_cell.angle_alpha 90
_cell.angle_beta 90
_cell.angle_gamma 90
loop_
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
1 N N GLY A 1 -0.5 1.0 1.0
2 C CA GLY A 1 0.5 1.0 1.0
`;

function source(value: string) {
  const option = SOURCES.find((s) => s.value === value);
  if (!option) throw new Error(`Missing source ${value}`);
  return option;
}

describe("Edit > Download > Structure source", () => {
  it("offers only the four implemented sources", () => {
    expect(SOURCES.filter((s) => s.fetchFrame).map((s) => s.value)).toEqual([
      "pubchem",
      "pdb",
      "alphafold",
      "url",
    ]);
  });

  it("fetches 1CRN from RCSB and passes one frame with three backbone atoms", async () => {
    const frames: Frame[] = [];
    const calls: string[] = [];
    await downloadStructure(
      source("pdb"),
      " 1crn ",
      (frame) => frames.push(frame),
      async (url) => {
        calls.push(String(url));
        return new Response(PDB);
      },
    );
    try {
      expect(calls).toEqual(["https://files.rcsb.org/download/1CRN.pdb"]);
      expect(frames).toHaveLength(1);
      const atoms = frames[0].get("atoms");
      expect(atoms.nRows).toBe(3);
      expect([...(atoms.copy("atomic_number") as BigUint64Array)]).toEqual([
        7n,
        6n,
        6n,
      ]);
      expect((atoms.copy("x") as Float64Array)[0]).toBeCloseTo(17.047);
    } finally {
      for (const frame of frames) frame.free();
    }
  });

  for (const [field, ext, content, atomCount] of [
    ["pdbUrl", "pdb", PDB, 3],
    ["cifUrl", "cif", MMCIF, 2],
  ] as const) {
    it(`looks up P69905 in AlphaFold DB and reads the advertised .${ext} model`, async () => {
      const model = `https://alphafold.ebi.ac.uk/files/AF-P69905-F1-model_v6.${ext}`;
      const calls: string[] = [];
      const counts: number[] = [];
      await downloadStructure(
        source("alphafold"),
        " p69905 ",
        (frame) => {
          counts.push(frame.get("atoms").nRows);
          frame.free();
        },
        async (url) => {
          calls.push(String(url));
          return calls.length === 1
            ? Response.json([{ [field]: model }])
            : new Response(content);
        },
      );
      expect(calls).toEqual([
        "https://alphafold.ebi.ac.uk/api/prediction/P69905",
        model,
      ]);
      expect(counts).toEqual([atomCount]);
    });
  }

  it("reads the first XYZ model from the URL path despite a query and fragment", async () => {
    const input = "http://example.test/water%20sample.XYZ?id=1CRN#file.pdb";
    const counts: number[] = [];
    await downloadStructure(
      source("url"),
      input,
      (frame) => {
        counts.push(frame.get("atoms").nRows);
        frame.free();
      },
      async (url) => {
        expect(url).toBe(input);
        return new Response(
          "3\nwater\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n1\nHe\nHe 0 0 0\n",
        );
      },
    );
    expect(counts).toEqual([3]);
  });

  // Unicode uppercasing can expand ß into SS or turn dotless ı into I.
  // Neither character belongs to a PDB ID or UniProt accession.
  for (const [value, valid, malformed] of [
    ["pdb", "1ssi", ["1ßi", "1ssı"]],
    ["alphafold", "q9y6i3", ["q9y6ı3"]],
    ["alphafold", "p0ss01", ["p0ß01"]],
  ] as const) {
    for (const input of [valid, ...malformed]) {
      it(`checks the original ${value} identifier "${input}" before case conversion`, async () => {
        const counts: number[] = [];
        const model = "https://example.test/model.pdb";
        const result = downloadStructure(
          source(value),
          input,
          (frame) => {
            counts.push(frame.get("atoms").nRows);
            frame.free();
          },
          async (url) =>
            value === "alphafold" && String(url) !== model
              ? Response.json([{ pdbUrl: model }])
              : new Response(PDB),
        );
        if (input === valid) {
          await result;
          expect(counts).toEqual([3]);
        } else {
          await expect(result).rejects.toThrow(input);
          expect(counts).toEqual([]);
        }
      });
    }
  }

  for (const [value, input] of [
    ["pdb", "abcd"],
    ["alphafold", "123456"],
    ["url", "file:///tmp/water.xyz"],
    ["url", "https://example.test/file.unknown"],
    ["url", "https://example.test/no-extension"],
    ["url", "https://example.test/trajectory.xtc"],
  ]) {
    it(`rejects ${input} before fetching or placing`, async () => {
      let fetched = false;
      let placed = false;
      await expect(
        downloadStructure(
          source(value),
          input,
          () => {
            placed = true;
          },
          async () => {
            fetched = true;
            return new Response(PDB);
          },
        ),
      ).rejects.toThrow(input);
      expect(fetched).toBe(false);
      expect(placed).toBe(false);
    });
  }

  for (const [value, input, response, reason] of [
    ["pdb", "9zzz", new Response(null, { status: 404 }), /404/],
    ["alphafold", "A0A024RBG1", Response.json([]), /no .*model/i],
    ["alphafold", "Q9Y261", new Response(null, { status: 404 }), /404/],
    [
      "url",
      "https://example.test/missing.xyz",
      new Response(null, { status: 404 }),
      /404/,
    ],
    ["url", "https://example.test/empty.xyz", new Response(""), /empty/i],
    [
      "url",
      "https://example.test/broken.pdb",
      new Response("<html>error</html>"),
      /atoms|pdb/i,
    ],
  ] as const) {
    it(`names ${input} in the download error and leaves placement alone`, async () => {
      let placed = false;
      const download = downloadStructure(
        source(value),
        input,
        () => {
          placed = true;
        },
        async () => response,
      );
      await expect(download).rejects.toThrow(input);
      await expect(download).rejects.toThrow(reason);
      expect(placed).toBe(false);
    });
  }
});
