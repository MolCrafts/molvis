import { expect, type Page } from "@playwright/test";

export async function loadWater(
  page: Page,
  baseURL: string | undefined,
  {
    controller,
    frameCount = 3,
  }: { controller?: URL; frameCount?: number } = {},
) {
  const url = new URL("/water.xyz", baseURL).href;
  const trajectory = Array.from(
    { length: frameCount },
    (_, z) => `3\nWater\nO 0 0 ${z}\nH 0.8 0 ${z}\nH 0 0.8 ${z}\n`,
  ).join("");
  await page.route(url, (route) =>
    route.fulfill({ contentType: "text/plain", body: trajectory }),
  );
  const query = new URLSearchParams({ url });
  if (controller) query.set("ws_url", controller.href);
  await page.goto(`/?${query}`);
  await expect(
    page.getByRole("button", {
      name: `Source water.xyz · ${frameCount} frames`,
    }),
  ).toBeVisible();
}
