import { describe, expect, it } from "@rstest/core";
import {
  compareCellValues,
  downloadInspectorTable,
  filterIndices,
  INSPECTOR_ROW_HEIGHT_COARSE,
  INSPECTOR_ROW_HEIGHT_FINE,
  resolveInspectorRowHeight,
  rowIndexFromContentY,
  sortIndices,
  toggleSort,
} from "@/lib/data-inspector-rows";

describe("resolveInspectorRowHeight", () => {
  it("uses 20px for fine pointer and 44px for coarse", () => {
    expect(resolveInspectorRowHeight(false)).toBe(INSPECTOR_ROW_HEIGHT_FINE);
    expect(resolveInspectorRowHeight(true)).toBe(INSPECTOR_ROW_HEIGHT_COARSE);
    expect(INSPECTOR_ROW_HEIGHT_COARSE).toBeGreaterThanOrEqual(44);
  });
});

describe("rowIndexFromContentY", () => {
  it("maps scroll + pointer into the correct virtual row", () => {
    const h = 20;
    // Mid-row 5 after scroll.
    expect(rowIndexFromContentY(5 * h + 10, h, 100)).toBe(5);
    // Coarse 44px rows.
    expect(rowIndexFromContentY(2 * 44 + 1, 44, 10)).toBe(2);
  });

  it("returns -1 out of range", () => {
    expect(rowIndexFromContentY(-1, 20, 5)).toBe(-1);
    expect(rowIndexFromContentY(100, 20, 3)).toBe(-1);
    expect(rowIndexFromContentY(0, 0, 3)).toBe(-1);
  });
});

describe("toggleSort", () => {
  it("cycles none → asc → desc → none on the same column", () => {
    const asc = toggleSort(null, "x");
    expect(asc).toEqual({ key: "x", dir: 1 });
    const desc = toggleSort(asc, "x");
    expect(desc).toEqual({ key: "x", dir: -1 });
    expect(toggleSort(desc, "x")).toBeNull();
  });

  it("switching columns always restarts ascending", () => {
    const desc = { key: "x", dir: -1 as const };
    expect(toggleSort(desc, "y")).toEqual({ key: "y", dir: 1 });
  });
});

describe("compareCellValues", () => {
  it("orders numeric strings numerically, not lexically", () => {
    expect(compareCellValues("9", "10", 1)).toBeLessThan(0);
    expect(compareCellValues("-26.2", "-19.5", 1)).toBeLessThan(0);
    expect(compareCellValues("2.5", "2.5", 1)).toBe(0);
  });

  it("falls back to locale comparison for non-numeric cells", () => {
    expect(compareCellValues("ALA", "GLN", 1)).toBeLessThan(0);
    expect(compareCellValues("GLN", "ALA", -1)).toBeLessThan(0);
  });

  it("direction flips the numeric order", () => {
    expect(compareCellValues("1", "2", -1)).toBeGreaterThan(0);
  });

  it("sorts finite keys across NaNs and keeps NaNs last in both directions", () => {
    const keys = Float64Array.of(3, NaN, -1, 3, NaN, 2);
    const sort = (dir: 1 | -1) =>
      sortIndices(
        null,
        keys.length,
        (a, b) => compareCellValues(keys[a], keys[b], dir) || a - b,
      );
    expect(Array.from(sort(1))).toEqual([2, 5, 0, 3, 1, 4]);
    expect(Array.from(sort(-1))).toEqual([0, 3, 5, 2, 1, 4]);
  });

  it("missing cells sort last in both directions", () => {
    expect(compareCellValues(undefined, "1", 1)).toBeGreaterThan(0);
    expect(compareCellValues(undefined, "1", -1)).toBeGreaterThan(0);
    expect(compareCellValues("1", undefined, 1)).toBeLessThan(0);
    expect(compareCellValues(undefined, undefined, 1)).toBe(0);
  });
});

describe("filterIndices", () => {
  it("keeps only passing indices, in order", () => {
    const kept = filterIndices(6, (i) => i % 2 === 0);
    expect(Array.from(kept)).toEqual([0, 2, 4]);
  });

  it("returns empty for zero count", () => {
    expect(filterIndices(0, () => true).length).toBe(0);
  });
});

describe("sortIndices", () => {
  const keys = Float64Array.from([3, 1, 2]);

  it("argsorts the identity range when base is null", () => {
    const sorted = sortIndices(null, 3, (a, b) => keys[a] - keys[b]);
    expect(Array.from(sorted)).toEqual([1, 2, 0]);
  });

  it("argsorts a filtered base without mutating it", () => {
    const base = Uint32Array.from([0, 2]);
    const sorted = sortIndices(base, 3, (a, b) => keys[a] - keys[b]);
    expect(Array.from(sorted)).toEqual([2, 0]);
    expect(Array.from(base)).toEqual([0, 2]);
  });
});

describe("downloadInspectorTable", () => {
  const columns = [
    { name: "element", dtype: "string" },
    { name: "x", dtype: "f64" },
    { name: "id", dtype: "u64" },
    { name: 'label, "Å"', dtype: "string" },
  ];
  const atoms = {
    nRows: 3,
    copy(name: string) {
      switch (name) {
        case "element":
          return ["O", "C", "H"];
        case "x":
          return Float64Array.of(1.2345678901234567, 0, -1.2e-10);
        case "id":
          return BigUint64Array.of(9007199254740993n, 2n, 3n);
        default:
          return ["one, two", "omitted", 'a"b\r\nc'];
      }
    },
  };
  const bonds = {
    count: 3,
    i: Uint32Array.of(0, 1, 1),
    j: Uint32Array.of(1, 2, 0),
    order: Uint32Array.of(1, 1, 2),
  };

  it("exports filtered and sorted atom indices with raw values and escaped fields", async () => {
    const kept = filterIndices(atoms.nRows, (i) => i !== 1);
    const indices = sortIndices(kept, atoms.nRows, (a, b) => b - a);
    const files: File[] = [];
    downloadInspectorTable({ atoms, columns }, indices, (blob, name) =>
      files.push(new File([blob], name, { type: blob.type })),
    );
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe("atoms.csv");
    expect(files[0].type).toContain("text/csv");
    expect(await files[0].text()).toBe(
      'index,element,x,id,"label, ""Å"""\r\n' +
        '2,H,-1.2e-10,3,"a""b\r\nc"\r\n' +
        '0,O,1.2345678901234567,9007199254740993,"one, two"',
    );
  });

  it("uses bond display order and defaults absent orders to one", async () => {
    const files: File[] = [];
    const save = (blob: Blob, name: string) =>
      files.push(new File([blob], name));
    downloadInspectorTable({ bonds }, Uint32Array.of(2, 0), save);
    downloadInspectorTable({ bonds: { ...bonds, order: null } }, null, save);
    expect(files[0].name).toBe("bonds.csv");
    expect(await files[0].text()).toBe("index,i,j,order\r\n2,1,0,2\r\n0,0,1,1");
    expect(await files[1].text()).toBe(
      "index,i,j,order\r\n0,0,1,1\r\n1,1,2,1\r\n2,1,0,1",
    );
  });

  it("exports only headers for filters that keep no rows", async () => {
    const empty = filterIndices(3, () => false);
    const files: Blob[] = [];
    downloadInspectorTable({ atoms, columns }, empty, (file) =>
      files.push(file),
    );
    downloadInspectorTable({ bonds }, empty, (file) => files.push(file));
    expect(await files[0].text()).toBe('index,element,x,id,"label, ""Å"""');
    expect(await files[1].text()).toBe("index,i,j,order");
  });
});
