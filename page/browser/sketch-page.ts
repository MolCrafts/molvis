import path from "node:path";
import type { Page } from "@playwright/test";

export async function openSketchPage(page: Page, query = "") {
  const dist = path.resolve(
    import.meta.dirname,
    "../../sketch-viewer/python-dist",
  );
  await page.route("**/sketch-page/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(
      "/sketch-page/".length,
    );
    const asset = path.join(dist, file);
    try {
      await route.fulfill({ path: asset });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto(`/sketch-page/index.html${query}`);
}
