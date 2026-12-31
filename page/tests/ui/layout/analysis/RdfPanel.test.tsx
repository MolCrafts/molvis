import type { RdfResult } from "@molcrafts/molvis-stage";
import { expect, it } from "@rstest/core";
import { renderToStaticMarkup } from "react-dom/server";
import {
  PairTable,
  pairCsv,
} from "../../../../src/ui/layout/analysis/RdfPanel";

// Three atoms on a line at 0, 1 and 2 Å. Two self pairs in the second bin.
const result: RdfResult = {
  representation: "pair",
  yLabel: "p(r)",
  rMin: 0,
  rMax: 1.5,
  nBins: 2,
  dr: 0.75,
  nParticles: 3,
  hasReferenceVolume: false,
  volume: Number.NaN,
  r: Float64Array.of(0.375, 1.125),
  rUpper: Float64Array.of(0.75, 1.5),
  y: Float64Array.of(0, 2),
  counts: Float64Array.of(0, 2),
  gr: new Float64Array(2),
  density: Float64Array.of(0, 2 / (4 * Math.PI * 1.125 ** 2 * 0.75)),
  coordinationNumber: Float64Array.of(0, 4 / 3),
};

it("shows the upper edge and coordination number alongside the bin center", () => {
  const table = renderToStaticMarkup(<PairTable result={result} />);
  expect(table).toContain(">CN<");
  expect(table).toContain(">1.1250<");
  expect(table).toContain(">1.5000<");
  expect(table).toContain(">1.3333<");
});

it("exports the upper edges and unrounded coordination numbers for every bin", () => {
  const [header, first, second] = pairCsv(result).split("\n");
  expect(header.split(",").slice(-2)).toEqual([
    "r_upper",
    "coordination_number",
  ]);
  expect(first.split(",").slice(-2)).toEqual(["0.75", "0"]);
  expect(second.split(",").slice(-2)).toEqual(["1.5", "1.3333333333333333"]);
});
