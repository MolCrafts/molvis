import { expect, type Locator, test } from "@playwright/test";
import { loadWater } from "./structure";

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`No visible bounds for ${locator}`);
  return box;
}

test("C4.4 C5.2 C5.3 C8.7 commands stay ordered in one row of the application bar and expose their names on hover", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  const bar = page
    .locator("header")
    .filter({ has: page.getByRole("toolbar", { name: "File commands" }) });
  // The bar sizes to its content: one row of commands.
  const barBox = await bar.boundingBox();
  const commandBox = await bar.getByRole("button").first().boundingBox();
  if (!barBox || !commandBox) throw Error("Missing application bar");
  expect(barBox.height).toBeGreaterThanOrEqual(commandBox.height);
  expect(barBox.height).toBeLessThan(2 * commandBox.height);
  const mark = bar.getByRole("img", { name: "MolVis", exact: true });
  await expect(mark).toBeVisible();
  await expect(bar.getByText("MolVis", { exact: true })).toBeHidden();
  await mark.hover();
  await expect(
    page.getByRole("tooltip").filter({ hasText: /^MolVis$/ }),
  ).toBeVisible();
  const buttons = bar.getByRole("button");
  const commands = [
    /^Open structure$/,
    /^Save scene \(/,
    /^Export$/,
    /^Undo \(/,
    /^Redo \(/,
    /^Screenshot$/,
    /^Reset view$/,
    /^Fullscreen/,
    /^2D sketch$/,
    /^Open compute panel$/,
    /^Close tools panel$/,
    /^Theme$/,
    /^Settings$/,
    /^More commands$/,
  ];
  await expect(buttons).toHaveCount(commands.length);
  for (const [index, command] of commands.entries()) {
    const button = buttons.nth(index);
    await expect(button).toHaveAccessibleName(command);
    if (await button.isEnabled()) {
      await button.hover();
      await expect(
        page.getByRole("tooltip").filter({ hasText: command }),
      ).toBeVisible();
    }
  }
  const search = bar.getByRole("combobox", { name: "Search commands" });
  const field = await bounds(search.locator(".."));
  expect(field.x).toBeGreaterThan((await bounds(buttons.nth(2))).x);
  expect(field.x + field.width).toBeLessThan((await bounds(buttons.nth(3))).x);
  await search.click();
  const menu = page.getByRole("listbox", { name: "Commands" });
  await expect(menu).toBeVisible();
  const redo = menu.getByRole("option", { name: /Redo/ });
  await expect(redo.locator("kbd")).toHaveText([
    (await page.evaluate(() => /Mac|iP(hone|ad|od)/.test(navigator.userAgent)))
      ? "Cmd"
      : "Ctrl",
    "Shift",
    "Z",
  ]);
  const popup = await bounds(menu);
  expect(popup.y).toBeGreaterThanOrEqual(field.y + field.height);
  expect(popup.y - field.y - field.height).toBeLessThan(12);
  expect(
    Math.abs(popup.x + popup.width / 2 - field.x - field.width / 2),
  ).toBeLessThan(1);
});

test("C4.5 C5.4 C5.10 icon-only mode rail survives closing its panel and the selected pipeline step uses neutral fill", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 2560, height: 1291 });
  await page.emulateMedia({ colorScheme: "dark" });
  await loadWater(page, baseURL);
  const modes = page.getByRole("tablist", { name: "Viewer modes" });
  expect(await modes.getByRole("tab").allTextContents()).toEqual([
    "",
    "",
    "",
    "",
    "",
  ]);
  const panel = page.getByRole("complementary", { name: "Right panel" });
  await panel.getByRole("button", { name: "Close panel" }).click();
  await expect(panel).toBeHidden();
  const view = modes.getByRole("tab", { name: /^View/ });
  await view.hover();
  const tooltip = page.getByRole("tooltip").filter({ hasText: "View (1)" });
  await expect(tooltip).toBeVisible();
  expect((await bounds(tooltip)).y).toBeGreaterThanOrEqual(
    (await bounds(view)).y,
  );
  await view.click();
  await expect(panel).toBeVisible();
  await expect(tooltip).toBeHidden();
  const select = modes.getByRole("tab", { name: /^Select/ });
  await select.click();
  await page.getByRole("button", { name: "Expression selection" }).click();
  await expect(
    page.getByRole("textbox", { name: "Selection expression" }),
  ).toBeFocused();
  await view.click();
  expect((await bounds(panel)).width).toBeLessThanOrEqual(384);
  await panel.getByRole("button", { name: "Add source or modifier" }).click();
  await page.getByRole("menuitem", { name: "Slice", exact: true }).click();
  const remove = panel.getByRole("button", {
    name: "Remove selected modifier",
  });
  await expect(remove).toBeVisible();
  expect(
    await remove.evaluate((button) => {
      const ref = document.createElement("span");
      ref.style.backgroundColor = "var(--colorNeutralBackground1Selected)";
      button.append(ref);
      const expected = getComputedStyle(ref).backgroundColor;
      ref.remove();
      for (let row = button.parentElement; row; row = row.parentElement) {
        if (getComputedStyle(row).backgroundColor === expected) return true;
      }
      return false;
    }),
  ).toBe(true);
});

test("Frames 01 and 05 · C4.2 Compute and Slice use the same typography for numeric values", async ({
  page,
}) => {
  await page.goto("/?demo=1");
  await expect(
    page.getByRole("button", { name: "Source Dopamine" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add source or modifier" }).click();
  await page.getByRole("menuitem", { name: "Slice", exact: true }).click();
  const face = (field: Locator) =>
    field.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.fontFamily, style.fontSize];
    });
  const expected = await face(
    page.getByLabel("Slice offset value", { exact: true }),
  );
  await page.getByRole("button", { name: "Open compute panel" }).click();
  for (const name of [
    "Number of bins (empty = Auto)",
    "r_min",
    "r_max (empty = Auto)",
  ])
    expect(
      await face(page.getByRole("textbox", { name, exact: true })),
    ).toEqual(expected);
});

test("Frame 05 · C7.3 C9.1 cluster analysis replaces the empty result with the demo structure's 22-atom cluster", async ({
  page,
}) => {
  await page.goto("/?demo=1");
  await expect(
    page.getByRole("button", { name: "Source Dopamine" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open compute panel" }).click();
  const picker = page.getByRole("combobox", { name: "Analysis", exact: true });
  await picker.click();
  await picker.fill("unmatched analysis");
  await expect(
    page.getByText("No analyses match “unmatched analysis”."),
  ).toBeVisible();
  await page.getByRole("option", { name: "Clear filter" }).click();
  await picker.fill("cluster");

  await page
    .getByRole("option", { name: "Cluster analysis", exact: true })
    .click();
  await expect(
    page.getByText("No clusters yet", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Compute clusters" }).click();
  await page.getByRole("tab", { name: "Data", exact: true }).click();
  await expect(
    page
      .getByRole("tabpanel", { name: "Data", exact: true })
      .getByText("22", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("No clusters yet", { exact: true })).toHaveCount(
    0,
  );
});

test("C5.5 numeric coordinates share their header's right edge and the element column remains separate", async ({
  page,
}) => {
  await page.goto("/?demo=1");
  await page.getByRole("button", { name: "Source Dopamine" }).waitFor();
  await page.getByRole("tab", { name: /^Select/ }).click();
  await page.getByRole("button", { name: "Expression selection" }).click();
  await page
    .getByRole("textbox", { name: "Selection expression" })
    .fill("element == 'O'");
  await page.getByRole("button", { name: "Apply expression" }).click();
  const panel = page.getByRole("table", { name: "Atoms", exact: true });
  const row = panel
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: "Focus atom 0" }) });
  await expect(row).toBeVisible();
  for (const [index, name] of ["#", "Element", "x", "y", "z"].entries()) {
    const header = await bounds(
      panel.getByRole("button", { name, exact: true }),
    );
    const cell = await bounds(row.getByRole("cell").nth(index));
    expect(
      Math.abs(header.x + header.width - cell.x - cell.width),
    ).toBeLessThan(2);
    if (name !== "Element") {
      // The number ends at the cell's content edge: end-aligned, however the
      // browser spells the alignment keyword.
      const gap = await row
        .getByRole("cell")
        .nth(index)
        .evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = range.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          const padding = parseFloat(getComputedStyle(el).paddingRight);
          return box.right - padding - text.right;
        });
      expect(Math.abs(gap)).toBeLessThan(1.5);
    }
  }
  const headers = panel.getByRole("columnheader");
  for (const button of await headers.getByRole("button").all()) {
    const hasGrip = await button.evaluate((el) => {
      const css = getComputedStyle(el);
      return (
        css.resize !== "none" && !["visible", "clip"].includes(css.overflowX)
      );
    });
    expect(hasGrip).toBe(false);
  }
  await panel.getByRole("button", { name: "x", exact: true }).click();
  await expect(
    panel.getByRole("columnheader", { name: "x", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await expect(headers.locator("svg")).toHaveCount(1);
});

test("C7.3 C8.2 with nothing loaded the bar still offers Open structure, and a no-match palette filter can be cleared with the keyboard", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Open structure", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Screenshot", exact: true }),
  ).toBeDisabled();
  const search = page.getByRole("combobox", { name: "Search commands" });
  await search.fill("unmatched command");
  await expect(
    page.getByText("No commands match “unmatched command”."),
  ).toBeVisible();
  await search.press("Tab");
  const clear = page.getByRole("button", { name: "Clear filter" });
  await expect(clear).toBeFocused();
  await clear.press("Enter");
  await expect(search).toHaveValue("");
  await expect(
    page.getByRole("option", { name: /File: Open structure/ }),
  ).toBeVisible();
});

test("C4.4 on a narrow screen the command palette opens just below the application bar", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await loadWater(page, baseURL);
  const bar = page
    .locator("header")
    .filter({ has: page.getByRole("toolbar", { name: "File commands" }) });
  await page.getByRole("combobox", { name: "Search commands" }).click();
  const list = page.getByRole("listbox", { name: "Commands" });
  await expect(list).toBeVisible();
  const barBox = await bar.boundingBox();
  const popupBox = await list.locator("..").boundingBox();
  if (!barBox || !popupBox) throw Error("Missing bar or palette");
  expect(Math.abs(popupBox.y - (barBox.y + barBox.height))).toBeLessThanOrEqual(
    1,
  );
});

test("C8.2 C9.3 the named 3D canvas follows the application bar in keyboard order and describes its frame", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  const scene = page.getByRole("img", { name: "3D molecular structure" });
  await expect(scene).toHaveAccessibleDescription(/3 atoms, .*Frame 1/);
  const more = page.getByRole("button", { name: "More commands" });
  await more.focus();
  // Between the two lies the tab strip: the tab, then its commands.
  await more.press("Tab");
  await expect(
    page.getByRole("tab", { name: "water.xyz", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Tab contents", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(scene).toBeFocused();
  await expect(scene).toHaveCSS("outline-style", "solid");
});

test("Frames 01 and 03 · C4.2 C5.1 the empty stage has no projection or step command, and populated numeric fields align at the end", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Open structure", exact: true }),
  ).toBeEnabled();
  await expect(page.getByLabel(/, camera view$/)).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Add source or modifier" }),
  ).toHaveCount(0);
  await page.goto("/?demo=1");
  const source = page.getByRole("button", { name: "Source Dopamine" });
  await expect(source).toBeVisible();
  await page.getByRole("button", { name: "Add source or modifier" }).click();
  await page.getByRole("menuitem", { name: "Slice", exact: true }).click();
  await expect(
    page.getByRole("spinbutton", { name: "Slice normal X" }),
  ).toHaveCSS("text-align", "end");
  const pixels = (node: Element) => parseFloat(getComputedStyle(node).fontSize);
  expect(
    await source.getByText("Source", { exact: true }).evaluate(pixels),
  ).toBeGreaterThan(
    await page
      .getByRole("heading", { name: "Pipeline", exact: true })
      .evaluate(pixels),
  );
});
