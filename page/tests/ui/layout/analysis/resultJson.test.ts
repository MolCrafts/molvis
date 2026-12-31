import { describe, expect, it } from "@rstest/core";
import { resultJsonBlob } from "../../../../src/ui/layout/analysis/resultJson";

describe("Compute result JSON", () => {
  it("keeps every frame, column, shape and nested value beyond the bar preview", async () => {
    const sizes = Uint32Array.from({ length: 64 }, (_, i) => i + 1);
    const centers = Float64Array.of(0.12345678901234568, 2, 3, 4, 5, 6);
    const value = {
      cluster_sizes: sizes,
      shape: [2, 3],
      shapes: { centers: [2, 3], cluster_sizes: [64] },
      centers,
      labels: ["Ar", "001", "β"],
      rows: [[false, null, { "bond order": Float32Array.of(1.5) }], []],
    };
    const result = [
      { frameIndex: 3, value },
      { frameIndex: 9, value: { ...value, centers: centers.subarray(3) } },
    ];

    const blob = resultJsonBlob(result);
    expect(blob.type).toBe("application/json");
    const expected = {
      ...value,
      cluster_sizes: [...sizes],
      centers: [...centers],
      rows: [[false, null, { "bond order": [1.5] }], []],
    };
    expect(JSON.parse(await blob.text())).toEqual([
      { frameIndex: 3, value: expected },
      { frameIndex: 9, value: { ...expected, centers: [4, 5, 6] } },
    ]);
  });

  it("writes exact decimal strings for scalar and array bigint values", async () => {
    const ids = BigUint64Array.of(0n, 9007199254740993n, 18446744073709551615n);
    const blob = resultJsonBlob({
      ids,
      selected: ids[1],
      offsets: [BigInt64Array.of(-9223372036854775808n)],
    });
    expect(JSON.parse(await blob.text())).toEqual({
      ids: ["0", "9007199254740993", "18446744073709551615"],
      selected: "9007199254740993",
      offsets: [["-9223372036854775808"]],
    });
  });

  it("distinguishes special floating-point values from zero and null", async () => {
    const blob = resultJsonBlob(
      Float64Array.of(0, -0, NaN, Infinity, -Infinity),
    );
    expect(JSON.parse(await blob.text())).toEqual([
      0,
      "-0",
      "NaN",
      "Infinity",
      "-Infinity",
    ]);
  });

  it("rejects an invalid date before its toJSON silently writes null", () => {
    const result = { frames: [{ timestamp: new Date(NaN) }] };
    expect(() => resultJsonBlob(result)).toThrow();
  });

  it("rejects a plugin object whose toJSON rounds its uint64 value", () => {
    const atom = {
      id: 9007199254740993n,
      toJSON() {
        return Number(this.id);
      },
    };
    expect(() => resultJsonBlob({ atoms: [atom] })).toThrow();
  });

  it("keeps typed array elements, explicit nulls and fields named toJSON", async () => {
    class AtomIds extends BigUint64Array {
      toJSON() {
        return Array.from(this, Number);
      }
    }
    const ids = new AtomIds([9007199254740993n]);
    const metadata = { toJSON: "label", at: null };
    const blob = resultJsonBlob({ ids, metadata });
    expect(JSON.parse(await blob.text())).toEqual({
      ids: ["9007199254740993"],
      metadata,
    });
  });

  it("fails instead of omitting fields or writing empty objects or nulls", () => {
    for (const bad of [
      undefined,
      Symbol(),
      () => 0,
      new Map(),
      new DataView(new ArrayBuffer(2)),
    ]) {
      expect(() => resultJsonBlob({ nested: [{ bad }] })).toThrow("bad");
    }
    expect(() => resultJsonBlob([undefined])).toThrow();
  });
});
