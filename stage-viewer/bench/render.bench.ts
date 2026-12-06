import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import {
  appendRun,
  type BenchHistory,
  type BenchResult,
  trendTable,
} from "./history";
import { measureInPage } from "./measure";

/**
 * Load, first frame, rotation and playback rates and memory at each size in
 * `MOLVIS_BENCH_SIZES` (atoms, comma separated). Results land in
 * `bench/results/latest.json` and are appended to the trend history at
 * `MOLVIS_BENCH_HISTORY`; the comparison table goes to stdout and, on CI,
 * to the job summary.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(HERE, "..", "dist");
const RESULTS = join(HERE, "results");
const SIZES = (process.env.MOLVIS_BENCH_SIZES ?? "100000,1000000,10000000")
  .split(",")
  .map((size) => Number(size.trim()));
const HISTORY =
  process.env.MOLVIS_BENCH_HISTORY ?? join(RESULTS, "history.json");
const WINDOW_MS = Number(process.env.MOLVIS_BENCH_WINDOW_MS ?? 3000);

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".css": "text/css",
};

/** Trajectory frames per size: enough to step through, bounded in memory. */
function framesFor(atoms: number): number {
  return atoms >= 10_000_000 ? 2 : atoms >= 1_000_000 ? 4 : 10;
}

/**
 * Serves the CDN bundle and the fixture, cross-origin isolated so the page
 * can measure its whole memory (WASM heap and workers included).
 */
function serve(): Promise<Server> {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://bench").pathname;
    const file =
      path === "/" ? join(HERE, "fixture.html") : normalize(join(DIST, path));
    if (!file.startsWith(DIST) && file !== join(HERE, "fixture.html")) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type": TYPES[extname(file)] ?? "application/octet-stream",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server)),
  );
}

function commit(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 12);
  return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
    encoding: "utf8",
  }).trim();
}

let server: Server;
let origin = "";
let renderer = "";
const results: BenchResult[] = [];

test.beforeAll(async () => {
  if (!existsSync(join(DIST, "main.js"))) {
    throw new Error("Build the bundle first: npm run build:stage-viewer");
  }
  server = await serve();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(() => {
  server?.close();
  if (results.length === 0) return;
  mkdirSync(RESULTS, { recursive: true });
  const run = {
    commit: commit(),
    date: new Date().toISOString(),
    renderer,
    results,
  };
  writeFileSync(
    join(RESULTS, "latest.json"),
    `${JSON.stringify(run, null, 2)}\n`,
  );
  const before: BenchHistory = existsSync(HISTORY)
    ? JSON.parse(readFileSync(HISTORY, "utf8"))
    : { runs: [] };
  const history = appendRun(before, run);
  mkdirSync(dirname(HISTORY), { recursive: true });
  writeFileSync(HISTORY, `${JSON.stringify(history, null, 2)}\n`);
  const table = trendTable(history);
  process.stdout.write(`\n${table}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary)
    writeFileSync(summary, `## Render benchmark\n\n${table}`, { flag: "a" });
});

for (const atoms of SIZES) {
  test(`${atoms} atoms`, async ({ page }) => {
    page.on("pageerror", (error) => {
      throw error;
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(
      () => {
        const state = document.getElementById("viewer")?.dataset.state;
        return state === "ready" || state === "error";
      },
      null,
      { timeout: 120_000 },
    );
    await expect(page.locator("#viewer")).toHaveAttribute(
      "data-state",
      "ready",
    );

    const measured = await page.evaluate(measureInPage, {
      atoms,
      frames: framesFor(atoms),
      windowMs: WINDOW_MS,
    });
    renderer = measured.renderer;
    results.push(measured.result);
    expect(measured.result.rotationFps).toBeGreaterThan(0);
  });
}
