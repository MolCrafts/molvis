import { describe, expect, it } from "@rstest/core";
import { toDomainUint } from "../src/domain_uint";

describe("toDomainUint", () => {
  it("preserves mixed identifiers across the safe number and u64 boundaries", () => {
    const ids = toDomainUint([
      0n,
      Number.MAX_SAFE_INTEGER,
      9007199254740993n,
      18446744073709551615n,
      0,
    ]);
    expect(ids).toBeInstanceOf(BigUint64Array);
    expect([...ids]).toEqual([
      0n,
      9007199254740991n,
      9007199254740993n,
      18446744073709551615n,
      0n,
    ]);
  });

  it.each([
    -1,
    -1n,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    18446744073709551616n,
  ])("rejects %s inside a mixed column", (invalid) => {
    expect(() => toDomainUint([7n, invalid, 9])).toThrow(RangeError);
  });
});
