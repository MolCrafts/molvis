import { expect, type Page, test } from "@playwright/test";
import { accessibilityViolations } from "./axe";
import { loadWater } from "./structure";

const canvases = (page: Page) =>
  page.getByRole("img", { name: "3D molecular structure" });
const tab = (page: Page, name: string) =>
  page.getByRole("region", { name: "Documents" }).getByRole("tab", {
    name,
    exact: true,
  });
const press = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();

/** Choose what the tab in front shows, from its "Tab contents" menu. */
async function show(page: Page, item: string) {
  await press(page, "Tab contents");
  await page.getByRole("menuitemradio", { name: item, exact: true }).click();
}

async function openFile(page: Page, name: string, xyz: string) {
  const chooser = page.waitForEvent("filechooser");
  await press(page, "Open structure");
  await (await chooser).setFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(xyz),
  });
  // Off the button, whose tooltip would cover the tabs.
  await page.mouse.move(700, 500);
}

const HF = "2\nHF\nH 0 0 0\nF 0.92 0 0\n";

test("C5.1 a new tab holds its own structure, and the panels follow the tab in front", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await expect(tab(page, "water.xyz")).toBeVisible();
  await press(page, "New tab");
  await openFile(page, "hf.xyz", HF);
  await expect(tab(page, "hf.xyz")).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("button", { name: /^Source hf\.xyz/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Source water\.xyz/ }),
  ).toHaveCount(0);

  await tab(page, "water.xyz").click();
  await expect(
    page.getByRole("button", { name: "Source water.xyz · 3 frames" }),
  ).toBeVisible();
  // Side by side, each structure keeps its own canvas.
  await tab(page, "water.xyz").press("Control+Shift+ArrowRight");
  await expect(canvases(page)).toHaveCount(2);
  await expect(canvases(page).nth(0)).toBeInViewport();
  await expect(canvases(page).nth(1)).toBeInViewport();
  expect(
    await canvases(page).evaluateAll((all) =>
      all.map((el) => el.getAttribute("aria-description")).sort(),
    ),
  ).toEqual([
    expect.stringContaining("2 atoms"),
    expect.stringContaining("3 atoms"),
  ]);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Clicking a canvas brings its tab, and the panels, forward.
  await canvases(page)
    .and(page.locator('[aria-description^="2 atoms"]'))
    .click({ position: { x: 20, y: 200 } });
  await expect(
    page.getByRole("button", { name: /^Source hf\.xyz/ }),
  ).toBeVisible();
});

test("C5.1 one trajectory shows two frames at once in two tabs", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await press(page, "Tab contents");
  await page
    .getByRole("menuitem", { name: "Open a copy in a new tab" })
    .click();
  await expect(tab(page, "water.xyz (2)")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await tab(page, "water.xyz (2)").press("Control+Shift+ArrowRight");
  await expect(canvases(page).nth(1)).toHaveAttribute(
    "aria-description",
    /^3 atoms.*Frame 1/,
  );
  await press(page, "Next frame");
  await expect
    .poll(() =>
      canvases(page).evaluateAll((all) =>
        all
          .map(
            (el) =>
              el.getAttribute("aria-description")?.match(/Frame \d+/)?.[0],
          )
          .sort(),
      ),
    )
    .toEqual(["Frame 1", "Frame 2"]);
});

test("C5.1 a tab switches between the 3D structure and its 2D sketch, and closing it frees the structure", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  const board = page.getByRole("region", { name: "Molecule sketch composer" });
  await expect(
    page.getByRole("button", { name: "Close water.xyz", exact: true }),
  ).toHaveCount(0);
  await show(page, "2D sketch");
  await expect(board).toBeVisible();
  await expect(canvases(page)).toHaveCount(0);
  await show(page, "3D structure");
  await expect(canvases(page)).toBeInViewport();
  await expect(canvases(page)).toHaveAttribute("aria-description", /^3 atoms/);

  await press(page, "New tab");
  await openFile(page, "hf.xyz", HF);
  await expect(tab(page, "hf.xyz")).toBeVisible();
  await tab(page, "hf.xyz").press("Delete");
  await expect(tab(page, "hf.xyz")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Source water.xyz · 3 frames" }),
  ).toBeVisible();
  await press(page, "Tab contents");
  await expect(
    page.getByRole("menuitemradio", { name: "water.xyz", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitemradio", { name: /hf\.xyz/ }),
  ).toHaveCount(0);
});

test("C5.1 the toolbar's sketch opens beside the 3D structure and closes again", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await press(page, "2D sketch");
  const board = page.getByRole("region", { name: "Molecule sketch composer" });
  await expect(board).toBeInViewport();
  const left = await board.boundingBox();
  const right = await canvases(page).boundingBox();
  expect((left?.x ?? 0) + (left?.width ?? 0)).toBeLessThanOrEqual(
    (right?.x ?? 0) + 1,
  );
  await press(page, "2D sketch");
  await expect(board).toHaveCount(0);
  await expect(canvases(page)).toBeInViewport();
});

test("C8.4 closing the last tab of an edited structure asks first", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await press(page, "New tab");
  await expect(tab(page, "Structure 2")).toBeVisible();
  await page.getByRole("tab", { name: "Edit (3)", exact: true }).click();
  await canvases(page).click({ position: { x: 400, y: 300 } });
  const edited = tab(page, "Structure 2, unsaved changes");
  await expect(edited).toBeVisible();

  await edited.press("Delete");
  const dialog = page.getByRole("alertdialog", { name: "Close Structure 2?" });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(edited).toBeVisible();

  await edited.press("Delete");
  await dialog.getByRole("button", { name: "Close without saving" }).click();
  await expect(edited).toHaveCount(0);
  await expect(tab(page, "water.xyz")).toHaveAttribute("aria-selected", "true");
});
