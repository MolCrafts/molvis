/**
 * Benchmark trend: the runs kept between CI runs and the table that compares
 * the latest one with the run before it. Pure data — the runner owns files.
 */

/** One structure size measured in one run. */
export interface BenchResult {
  readonly atoms: number;
  /** `scene.set_trajectory` start to its scene being built. */
  readonly loadMs: number;
  /** `scene.set_trajectory` start to the first frame painted after it. */
  readonly firstFrameMs: number;
  /** Frames per second while the camera orbits. */
  readonly rotationFps: number;
  /** Trajectory frames shown per second while stepping through frames. */
  readonly playbackFps: number;
  /** Page memory (JS heap, WASM memory and workers) after loading. */
  readonly memoryMB: number;
}

export interface BenchRun {
  readonly commit: string;
  readonly date: string;
  /** The WebGL renderer string: a GPU, or SwiftShader on CI. */
  readonly renderer: string;
  readonly results: readonly BenchResult[];
}

export interface BenchHistory {
  readonly runs: readonly BenchRun[];
}

/** How many runs the trend keeps. */
export const KEPT_RUNS = 90;

/** `history` with `run` appended, dropping the oldest beyond `keep`. */
export function appendRun(
  history: BenchHistory,
  run: BenchRun,
  keep = KEPT_RUNS,
): BenchHistory {
  return { runs: [...history.runs, run].slice(-keep) };
}

const COLUMNS: readonly {
  readonly title: string;
  readonly key: Exclude<keyof BenchResult, "atoms">;
  readonly digits: number;
}[] = [
  { title: "Load (ms)", key: "loadMs", digits: 0 },
  { title: "First frame (ms)", key: "firstFrameMs", digits: 0 },
  { title: "Rotation (fps)", key: "rotationFps", digits: 1 },
  { title: "Playback (fps)", key: "playbackFps", digits: 1 },
  { title: "Memory (MB)", key: "memoryMB", digits: 0 },
];

/**
 * A Markdown table of the latest run, each value followed by its change
 * from the previous run that measured the same size.
 */
export function trendTable(history: BenchHistory): string {
  const latest = history.runs.at(-1);
  if (!latest) return "No benchmark runs recorded.\n";
  const previous = history.runs.at(-2);
  const lines = [
    `Commit \`${latest.commit}\` on ${latest.renderer}, ${latest.date}`,
    "",
    `| Atoms | ${COLUMNS.map((c) => c.title).join(" | ")} |`,
    `| ---: | ${COLUMNS.map(() => "---:").join(" | ")} |`,
  ];
  for (const result of latest.results) {
    const before = previous?.results.find((r) => r.atoms === result.atoms);
    const cells = COLUMNS.map((c) =>
      cell(result[c.key], before?.[c.key], c.digits),
    );
    lines.push(`| ${groupDigits(result.atoms)} | ${cells.join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

function cell(
  value: number,
  before: number | undefined,
  digits: number,
): string {
  const shown = value.toFixed(digits);
  if (before === undefined || before === 0) return shown;
  const change = ((value - before) / before) * 100;
  const sign = change < 0 ? "−" : "+";
  return `${shown} (${sign}${Math.abs(change).toFixed(1)}%)`;
}

function groupDigits(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}
