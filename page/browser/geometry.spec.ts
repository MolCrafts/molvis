import { expect, type Locator, test } from "@playwright/test";
import { appearance, assertDocumentBase } from "./document-base";
import { openSketchPage } from "./sketch-page";
import { loadWater } from "./structure";

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Missing layout box for ${locator}`);
  return box;
}

test("C2.1 C5.2 a menu and its portal leave the workbench exposed outside the menu", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await page.getByRole("button", { name: "Add source or modifier" }).click();
  await expect(
    page.getByRole("menu", { name: "Pipeline add menu" }),
  ).toBeVisible();
  const camera = page.getByLabel(/, camera view$/);
  const pointHitsCamera = () =>
    camera.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      return hit === button || button.contains(hit);
    });
  expect(await pointHitsCamera()).toBe(true);
  await page.keyboard.press("Escape");
  await camera.click();
  await expect(
    page.getByLabel("Stage commands", { exact: true }),
  ).toBeVisible();
});

for (const width of [1440, 900, 420]) {
  test(`C4.3 pipeline fields and row actions fit the tools panel at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await loadWater(page, baseURL);
    const panel = page.getByLabel("Right panel", { exact: true });
    const collapse = panel
      .getByRole("button", { name: "Collapse", exact: true })
      .first();
    await collapse.click();
    await panel
      .getByRole("button", { name: "Expand", exact: true })
      .first()
      .click();
    await panel.getByRole("button", { name: "Add source or modifier" }).click();
    await page.getByRole("menuitem", { name: "Slice", exact: true }).click();
    const x = panel.getByRole("spinbutton", { name: "Slice normal X" });
    await expect(x).toBeVisible();
    async function checkFields() {
      const rail = await bounds(panel);
      expect(rail.width).toBeGreaterThanOrEqual(319);
      let right = rail.x;
      for (const axis of ["X", "Y", "Z"]) {
        const input = await bounds(
          panel.getByRole("spinbutton", { name: `Slice normal ${axis}` }),
        );
        expect(input.x).toBeGreaterThanOrEqual(right);
        right = input.x + input.width;
      }
      expect(right).toBeLessThanOrEqual(rail.x + rail.width);
    }
    await checkFields();
    if (width === 1440) {
      await page
        .getByRole("separator", { name: "Resize tool panel" })
        .press("Home");
      await checkFields();
    }
  });
}

test("C4.3 C5.1 the screenshot title and footer fit the dialog and export has a modal backdrop", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await page.getByRole("button", { name: "Screenshot", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Screenshot" });
  await expect(
    dialog.getByRole("img", { name: "Screenshot preview" }),
  ).toBeVisible();
  const frame = await bounds(dialog);
  const title = await bounds(
    dialog.getByRole("heading", { name: "Screenshot" }),
  );
  expect(title.x - frame.x).toBeGreaterThan(7);
  const footer = await bounds(dialog.getByRole("button", { name: "Cancel" }));
  expect(frame.y + frame.height - footer.y - footer.height).toBeLessThan(40);
  await dialog.getByRole("checkbox", { name: "Transparent" }).uncheck();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Export Scene" }),
  ).toHaveAttribute("aria-modal", "true");
});

async function shareOfDialogHeight(content: Locator) {
  return content.evaluate((element) => {
    const dialog = element.closest('[role="dialog"]');
    if (!dialog) throw Error("Missing dialog");
    return element.clientHeight / dialog.clientHeight;
  });
}

test("C3.7 C4.3 popped-out charts use the dialog height", async ({ page }) => {
  // MolPlot paints on a canvas; record the font each canvas is asked to draw with.
  await page.addInitScript(() => {
    const painted = new WeakMap<HTMLCanvasElement, Set<string>>();
    const font = Object.getOwnPropertyDescriptor(
      CanvasRenderingContext2D.prototype,
      "font",
    );
    if (!font?.set) throw Error("Missing canvas font");
    const assign = font.set;
    Object.defineProperty(CanvasRenderingContext2D.prototype, "font", {
      ...font,
      set(this: CanvasRenderingContext2D, value: string) {
        assign.call(this, value);
        const fonts = painted.get(this.canvas) ?? new Set<string>();
        painted.set(this.canvas, fonts.add(value));
      },
    });
    Object.assign(window, {
      paintedFonts: (canvas: HTMLCanvasElement) => [
        ...(painted.get(canvas) ?? []),
      ],
    });
  });
  await page.goto("/?demo=1");
  await expect(
    page.getByRole("button", { name: "Source Dopamine" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open compute panel" }).click();
  await page.getByRole("button", { name: /^Compute self-histogram/ }).click();
  await page.getByRole("button", { name: "Pop out chart" }).click();
  const chart = page.getByRole("dialog", { name: "p(r)" });
  const plot = chart.locator("[data-molvis-chart-host] canvas");
  await expect(plot).toBeVisible();
  const { family } = await appearance(chart);
  const families = (value: string) => value.replace(/["']/g, "");
  await expect
    .poll(async () => {
      const fonts = await plot.evaluate((canvas) =>
        (
          window as unknown as {
            paintedFonts(canvas: Element): string[];
          }
        ).paintedFonts(canvas),
      );
      return (
        fonts.length > 0 &&
        fonts.every((font) => families(font).endsWith(families(family)))
      );
    })
    .toBe(true);
  expect(await shareOfDialogHeight(plot)).toBeGreaterThan(0.7);
});

test("C4.3 stage command menus stay at the pointer in Edit and Measure", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  const canvas = page
    .getByRole("region", { name: "MolVis molecular viewer" })
    .locator("canvas")
    .first();
  for (const mode of ["Edit", "Measure"]) {
    await page.getByRole("tab", { name: new RegExp(`^${mode} \\(`) }).click();
    const view = await bounds(canvas);
    const position = { x: 240, y: 200 };
    await canvas.click({ button: "right", position });
    const menu = page.getByLabel("Stage commands", { exact: true });
    await expect(menu).toBeVisible();
    const box = await bounds(menu);
    expect(Math.abs(box.x - view.x - position.x)).toBeLessThan(4);
    expect(Math.abs(box.y - view.y - position.y)).toBeLessThan(4);
    await page.keyboard.press("Escape");
  }
});

test("C7.4 C8.4 failed input ends the stage reading status and offers recovery", async ({
  page,
  baseURL,
}) => {
  const url = new URL("/broken.xyz", baseURL).href;
  await page.route(url, (route) =>
    route.fulfill({ contentType: "text/plain", body: "this is not xyz\n" }),
  );
  await page.goto(`/?${new URLSearchParams({ url })}`);
  const error = page.getByText("Could not open broken.xyz.", { exact: true });
  await expect(error).toBeVisible();
  const failure = page
    .getByRole("alert")
    .filter({ hasText: "Could not open broken.xyz." });
  await expect(page.getByText(/Check that the contents match/)).toBeHidden();
  await expect(page.getByText(/^Reading broken\.xyz/)).toHaveCount(0);
  await expect(page.getByText(/^Could not load broken\.xyz:/)).toHaveCount(0);
  await failure.getByRole("button", { name: "Details" }).click();
  await expect(
    failure.getByText("Check that the contents match the file format.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    failure.getByText(
      "Failed to load broken.xyz: XYZ coords (xyz) open: finishIndex: invalid atom count line at byte 0: this is not xyz",
      { exact: true },
    ),
  ).toBeVisible();
  await failure.getByRole("button", { name: "Dismiss" }).click();
  await expect(failure).toHaveCount(0);
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("button", { name: "Open structure", exact: true })
    .click();
  await (await chooser).setFiles({
    name: "fixed.xyz",
    mimeType: "text/plain",
    buffer: Buffer.from("1\nFixed\nH 0 0 0\n"),
  });
  await expect(
    page.getByRole("button", { name: "Source fixed.xyz" }),
  ).toBeVisible();
  await expect(error).toHaveCount(0);
});

test("C7.4 the workbench reports and dismisses a viewer runtime failure", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page
    .getByRole("dialog", { name: "Right panel" })
    .getByRole("button", { name: "Close panel" })
    .click();
  await page.evaluate(
    (message) => window.dispatchEvent(new ErrorEvent("error", { message })),
    "Scene update failed",
  );
  const bar = page
    .getByRole("alert")
    .filter({ hasText: "The viewer encountered an error." });
  await expect(
    bar.getByText("The viewer encountered an error.", { exact: true }),
  ).toBeVisible();
  await bar.getByRole("button", { name: "Details" }).click();
  await expect(
    bar.getByText("Error: Scene update failed", { exact: true }),
  ).toBeVisible();
  await bar.getByRole("button", { name: "Dismiss" }).click();
  await expect(bar).toHaveCount(0);
});

test("C7.4 the stage's own status panel discloses and dismisses a failure", async ({
  page,
  baseURL,
}) => {
  // An embedded stage has no workbench around it and reports in its own panel.
  await page.addInitScript(() => {
    Object.assign(window, {
      __MOLVIS_VSCODE_INIT__: {
        config: { ui: { showStatusPanel: true } },
        mount: { chrome: { statusBar: false } },
      },
    });
  });
  const url = new URL("/broken.xyz", baseURL).href;
  await page.route(url, (route) =>
    route.fulfill({ contentType: "text/plain", body: "this is not xyz\n" }),
  );
  await page.goto(`/?${new URLSearchParams({ url })}`);
  const panel = page.locator(".molvis-status-panel");
  const diagnostic = panel.getByText(/invalid atom count line/);
  await panel.getByRole("button", { name: "Details" }).click();
  await expect(diagnostic).toBeVisible();
  await panel.getByLabel("Dismiss", { exact: true }).click();
  await expect(panel).toBeHidden();
});

test("C7.4 correcting the SMILES input clears its parser error", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await page.getByRole("tab", { name: "Edit (3)" }).click();
  await page.getByRole("button", { name: "SMILES", exact: true }).click();
  const field = page.getByRole("textbox", { name: "SMILES string" });
  await field.fill("C[");
  await field.press("Enter");
  const sentence = page.getByText("Could not parse the SMILES string.", {
    exact: true,
  });
  const bar = page.getByRole("alert").filter({ has: sentence });
  await expect(sentence).toBeVisible();
  await expect(bar.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  await bar.getByRole("button", { name: "Details" }).click();
  await expect(
    bar.getByText(
      "SMILES parse error: SMILES parse error at position 2: unclosed bracket '['\n  C[\n    ^",
      { exact: true },
    ),
  ).toBeVisible();
  await field.fill("CO");
  await expect(bar).toHaveCount(0);
});

test("C3.7 C6.1 the packaged sketch editor themes its document and supplies every tool icon under its own URL", async ({
  page,
}) => {
  await openSketchPage(page);
  const board = page.getByRole("region", { name: "Molecule sketch composer" });
  await expect(board.getByLabel("Ring", { exact: true })).toBeVisible();
  const body = page.locator("body");
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode });
    await expect(body).toHaveCSS(
      "background-color",
      mode === "dark" ? "rgb(41, 41, 41)" : "rgb(255, 255, 255)",
    );
    const theme = await appearance(body);
    expect(theme.family).toContain("Segoe UI");
    await expect(board).toHaveCSS("font-family", theme.family);
    await expect(board).toHaveCSS("color", theme.color);
    await assertDocumentBase(body);
  }
  const icons = board.locator(".molvis-sketch-icon");
  const tools = board.getByRole("toolbar", { name: "Drawing tools" });
  await expect(tools.getByLabel("Atom (A)", { exact: true })).toHaveText("C");
  for (const name of [
    "Select (V)",
    "Pan (H)",
    "Bond",
    "Chain",
    "Ring",
    "Charge",
    "Stereo",
    "Erase (E)",
    "Text (T)",
    "Rectangle (R)",
    "Circle or ellipse (O)",
    "Repeat brackets",
  ]) {
    await expect(tools.getByLabel(name, { exact: true })).toBeVisible();
  }
  const widths = await icons.evaluateAll(async (masks) =>
    Promise.all(
      masks.map(async (mask) => {
        const url =
          getComputedStyle(mask).maskImage.match(/^url\("(.*)"\)$/)?.[1];
        if (!url) throw new Error("Missing tool icon mask");
        const image = new Image();
        image.src = url;
        await image.decode();
        return image.naturalWidth;
      }),
    ),
  );
  expect(widths.every((width) => width > 0)).toBe(true);
});

test("C4.3 stage chrome clears playback controls and the fullscreen camera card contains its fields", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await page.getByRole("button", { name: "Open compute panel" }).click();
  await page
    .getByRole("separator", { name: "Resize compute panel" })
    .press("End");
  await page
    .getByRole("separator", { name: "Resize tool panel" })
    .press("Home");
  await expect(page.getByText(/^FPS:/)).toBeHidden();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("switch", { name: "Show frame rate" }).click();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  const last = await bounds(page.getByRole("button", { name: "Last frame" }));
  const fps = await bounds(page.getByText(/^FPS:/));
  expect(fps.y + fps.height).toBeLessThanOrEqual(last.y);
  await page.getByRole("button", { name: "Fullscreen (hide UI)" }).click();
  await expect(
    page.getByRole("button", { name: "Exit fullscreen" }),
  ).toBeVisible();
  await expect(
    page.getByRole("tablist", { name: "Viewer modes" }),
  ).toBeHidden();
  const card = await bounds(
    page.getByText("Camera Trajectory", { exact: true }).locator(".."),
  );
  for (const field of await page
    .getByRole("spinbutton", { name: /^Camera trajectory/ })
    .all()) {
    const input = await bounds(field);
    expect(input.x + input.width).toBeLessThan(card.x + card.width);
  }
});

async function expectVisibleRail(slider: Locator) {
  const png = await slider.screenshot({ scale: "css" });
  const coverage = await slider.page().evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Cannot read slider pixels");
    context.drawImage(image, 0, 0);
    const row = (y: number) => context.getImageData(0, y, image.width, 1).data;
    const track = row(Math.floor(image.height / 2));
    const surface = row(1);
    // Compare the centerline to the adjacent surface, away from rounded ends.
    const inset = Math.ceil(image.width * 0.1);
    let visible = 0;
    for (let x = inset; x < image.width - inset; x++) {
      const i = x * 4;
      const contrast = Math.max(
        Math.abs(track[i] - surface[i]),
        Math.abs(track[i + 1] - surface[i + 1]),
        Math.abs(track[i + 2] - surface[i + 2]),
      );
      if (contrast > 48) visible++;
    }
    return visible / (image.width - 2 * inset);
  }, png.toString("base64"));
  expect(coverage, "fraction of slider length visibly painted").toBeGreaterThan(
    0.9,
  );
}

test("C5.1 C8.2 the Slice offset rail stays visible and arrows change the offset by a tenth", async ({
  page,
}) => {
  await page.goto("/?demo=1");
  await expect(
    page.getByRole("button", { name: "Source Dopamine" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add source or modifier" }).click();
  await page.getByRole("menuitem", { name: "Slice", exact: true }).click();
  const offset = page.getByRole("slider", { name: "Slice offset" });
  await expectVisibleRail(offset);
  await offset.press("ArrowRight");
  const first = Number(await offset.inputValue());
  await offset.press("ArrowRight");
  expect(Number(await offset.inputValue()) - first).toBeCloseTo(0.1, 5);
});

test("C5.1 C8.2 a long trajectory has a visible frame rail and seeks one frame per arrow", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL, { frameCount: 2048 });
  const frame = page.getByRole("slider", { name: "Trajectory frame" });
  await expectVisibleRail(frame);
  await frame.press("ArrowRight");
  await expect(frame).toHaveValue("1");
  await frame.press("ArrowLeft");
  await expect(frame).toHaveValue("0");
});
