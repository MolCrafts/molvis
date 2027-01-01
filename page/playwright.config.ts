import { createServer } from "node:net";
import { defineConfig } from "@playwright/test";

/** A port that is free now, so that worktrees can run the suite side by side. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === "object" && address ? address.port : 0),
      );
    });
  });
}

// Every worker reads this file again and inherits the port of the first reading.
process.env.MOLVIS_BROWSER_PORT ??= String(await freePort());
const port = Number(process.env.MOLVIS_BROWSER_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Invalid MOLVIS_BROWSER_PORT");
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: "./browser",
  // Each test has its own page; three run at once (the suite takes a third
  // of the time and passes the same).
  workers: 3,
  timeout: 90000,
  // A scene's first load starts MolWASM and software WebGL; with three tests
  // at once on a CI runner that can take longer than the 5 s default. An
  // assertion still fails when what it waits for never comes.
  expect: { timeout: 15000 },
  use: {
    actionTimeout: 12000,
    baseURL,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
    launchOptions: { args: ["--enable-unsafe-swiftshader"] },
  },
  webServer: {
    command: `npm run build && npm exec -- rsbuild preview --strict-port --host 127.0.0.1 --port ${port}`,
    url: baseURL,
    timeout: 180000,
    reuseExistingServer: false,
  },
});
