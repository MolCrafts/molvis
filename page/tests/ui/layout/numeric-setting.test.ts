import { expect, it } from "@rstest/core";
import { resolveNumericDraft } from "../../../src/ui/layout/numeric-setting";

it("C5.1 preserves the current setting for incomplete or nonfinite drafts", () => {
  for (const draft of ["", " ", "-", "Infinity", "NaN"])
    expect(resolveNumericDraft(draft, 7)).toBe(7);
});
it("C5.1 rounds from the minimum, clamps bounds and avoids decimal noise", () => {
  expect(resolveNumericDraft("0.29", 0, 0, 1, 0.1)).toBe(0.3);
  expect(resolveNumericDraft("7", 0, 1, 10, 4)).toBe(9);
  expect(resolveNumericDraft("20", 0, 1, 10, 4)).toBe(10);
  expect(resolveNumericDraft("-2", 0, 1)).toBe(1);
  expect(resolveNumericDraft("-1.25", 0)).toBe(-1.25);
});
