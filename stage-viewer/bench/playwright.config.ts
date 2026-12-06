import { defineConfig } from "@playwright/test";

/**
 * Render benchmarks against the built CDN bundle (`dist/`). GPU runs pass
 * `MOLVIS_BENCH_GPU=1`; otherwise Chromium renders with SwiftShader, as on CI.
 */
const gpu = process.env.MOLVIS_BENCH_GPU === "1";

export default defineConfig({
  testDir: ".",
  testMatch: "*.bench.ts",
  workers: 1,
  timeout: 30 * 60_000,
  reporter: "list",
  use: {
    viewport: { width: 1280, height: 720 },
    // Full Chromium: the headless shell has no GPU process and no
    // measureUserAgentSpecificMemory.
    channel: "chromium",
    launchOptions: {
      args: [
        // measureUserAgentSpecificMemory answers at once instead of at the
        // next garbage collection.
        "--enable-blink-features=ForceEagerMeasureMemory",
        ...(gpu
          ? ["--enable-gpu", "--ignore-gpu-blocklist"]
          : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]),
      ],
    },
  },
});
