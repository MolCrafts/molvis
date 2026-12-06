import { describe, expect, it } from "@rstest/core";
import {
  appendRun,
  type BenchHistory,
  type BenchRun,
  trendTable,
} from "../bench/history";

function run(commit: string, rotationFps: number, loadMs = 100): BenchRun {
  return {
    commit,
    date: "2026-12-06T00:00:00Z",
    renderer: "SwiftShader",
    results: [
      {
        atoms: 100_000,
        loadMs,
        firstFrameMs: 50,
        rotationFps,
        playbackFps: 20,
        memoryMB: 300,
      },
    ],
  };
}

describe("appendRun", () => {
  it("appends without touching the history it was given", () => {
    const before: BenchHistory = { runs: [run("a", 30)] };
    const after = appendRun(before, run("b", 40));
    expect(after.runs.map((r) => r.commit)).toEqual(["a", "b"]);
    expect(before.runs).toHaveLength(1);
  });

  it("keeps only the most recent runs", () => {
    let history: BenchHistory = { runs: [] };
    for (let i = 0; i < 5; i++)
      history = appendRun(history, run(`${i}`, 30), 3);
    expect(history.runs.map((r) => r.commit)).toEqual(["2", "3", "4"]);
  });
});

describe("trendTable", () => {
  it("compares the latest run with the one before it", () => {
    const history = appendRun({ runs: [run("a", 40, 200)] }, run("b", 30, 100));
    const table = trendTable(history);
    expect(table).toContain("| 100 000 |");
    // Rotation fell from 40 to 30 fps, load time halved.
    expect(table).toContain("30.0 (−25.0%)");
    expect(table).toContain("100 (−50.0%)");
  });

  it("shows the latest values alone on a first run", () => {
    const table = trendTable({ runs: [run("a", 30)] });
    expect(table).toContain("30.0");
    expect(table).not.toContain("%");
  });

  it("says so when there is no run yet", () => {
    expect(trendTable({ runs: [] })).toBe("No benchmark runs recorded.\n");
  });
});
