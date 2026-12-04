import { readFile } from "node:fs/promises";
import { expect, type Locator, test } from "@playwright/test";
import { openSketchPage } from "./sketch-page";

test("C5.1 C8.2 C9.2 Sketch opens, edits, saves and reloads a drawing with figure objects", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openSketchPage(page);
  const composer = page.getByRole("region", {
    name: "Molecule sketch composer",
  });
  const chooser = page.waitForEvent("filechooser");
  await composer
    .getByLabel("Open Sketch document…", { exact: true })
    .press("Enter");
  await (await chooser).setFiles({
    name: "figure.molvis-sketch.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        atoms: [],
        bonds: [],
        annotations: [
          {
            kind: "text",
            x: 0,
            y: 0,
            label: { text: "Starting drawing", size: 0.4 },
          },
        ],
      }),
    ),
  });
  const canvas = composer.getByLabel("2D molecule sketch");
  await canvas.press("t");
  await canvas.click({ position: { x: 200, y: 130 } });
  const editor = composer.getByRole("textbox", { name: "Figure text" });
  await editor.fill("Experiment 2");
  const input = await editor.boundingBox();
  const drawing = await canvas.boundingBox();
  if (!input || !drawing) throw Error("Missing drawing or text field");
  expect(input.y).toBeGreaterThan(drawing.y + 130);
  await editor.press("Control+Enter");
  await page.reload();
  await composer.getByLabel("Export image…", { exact: true }).press("Enter");
  const dialog = composer.getByLabel("Export image", { exact: true });
  const image = dialog.getByAltText("Image being exported");
  await expect(image).toBeVisible();
  const inkPixels = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    const paper = document.createElement("canvas");
    paper.width = element.naturalWidth;
    paper.height = element.naturalHeight;
    const context = paper.getContext("2d");
    if (!context) throw new Error("Cannot read the exported drawing");
    context.fillStyle = "white";
    context.fillRect(0, 0, paper.width, paper.height);
    context.drawImage(element, 0, 0);
    const pixels = context.getImageData(0, 0, paper.width, paper.height).data;
    let ink = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 128) ink++;
    return ink;
  });
  expect(inkPixels).toBeGreaterThan(0);
  const width = dialog.getByRole("textbox", {
    name: "Output width in pixels",
  });
  const height = dialog.getByRole("textbox", {
    name: "Output height in pixels",
  });
  const originalHeight = Number(await height.inputValue());
  await width.fill(String(Number(await width.inputValue()) * 2));
  expect(Number(await height.inputValue())).toBeCloseTo(originalHeight * 2, -1);
  await dialog.getByText("Manual crop", { exact: true }).press("Enter");
  const crop = dialog.getByRole("button", { name: /^Crop frame/ });
  const initial = await crop.boundingBox();
  await crop.press("Shift+ArrowLeft");
  expect((await crop.boundingBox())?.x).toBeLessThan(initial?.x ?? 0);
  await dialog.getByText("Cancel", { exact: true }).press("Enter");
  // Exercise the browser download sink, which is also used in embedded browsers.
  await page.evaluate(() =>
    Object.defineProperty(window, "showSaveFilePicker", { value: undefined }),
  );
  const download = page.waitForEvent("download");
  await composer
    .getByLabel("Save Sketch document", { exact: true })
    .press("Enter");
  const file = await download;
  expect(file.suggestedFilename()).toBe("drawing.molvis-sketch.json");
  const saved = JSON.parse(await readFile(await file.path(), "utf8"));
  expect(
    saved.annotations.map(
      (item: { label: { text: string } }) => item.label.text,
    ),
  ).toEqual(["Starting drawing", "Experiment 2"]);
});

test("C5.2 C5.3 C5.8 C7.4 Sketch names its shortcuts, confirms clear and recovers from an unreadable document", async ({
  page,
}) => {
  await openSketchPage(page);
  const composer = page.getByRole("region", {
    name: "Molecule sketch composer",
  });
  const mark = composer.getByRole("img", {
    name: "MolVis Sketch",
    exact: true,
  });
  await expect(mark).toBeVisible();
  await expect(
    composer.getByText("MolVis Sketch", { exact: true }),
  ).toBeHidden();
  await mark.hover();
  await expect(
    composer
      .locator("fluent-tooltip:popover-open")
      .filter({ hasText: "MolVis Sketch" }),
  ).toBeVisible();
  const text = composer.getByLabel("Text (T)", { exact: true });
  await text.focus();
  await expect(
    composer
      .locator("fluent-tooltip:popover-open")
      .filter({ hasText: "Text (T)" }),
  ).toBeVisible();
  const files = composer.getByRole("button", {
    name: "More sketch commands",
    exact: true,
  });
  await files.click();
  const menu = composer.getByRole("menu", {
    name: "More sketch commands",
    exact: true,
  });
  await expect(menu).toBeVisible();
  const triggerBox = await files.boundingBox();
  const menuBox = await menu.boundingBox();
  if (!triggerBox || !menuBox)
    throw new Error("Missing Sketch menu or trigger bounds");
  expect(menuBox.x).toBeLessThanOrEqual(triggerBox.x + triggerBox.width);
  expect(menuBox.x + menuBox.width).toBeGreaterThanOrEqual(triggerBox.x);
  expect(Math.abs(menuBox.y - triggerBox.y - triggerBox.height)).toBeLessThan(
    2,
  );
  await page.keyboard.press("Escape");
  const choose = page.waitForEvent("filechooser");
  await composer.getByLabel("Open Sketch document…", { exact: true }).click();
  await (await choose).setFiles({
    name: "broken.json",
    mimeType: "application/json",
    buffer: Buffer.from("{"),
  });
  const failure = composer
    .getByRole("alert")
    .filter({ hasText: "Could not open broken.json." });
  await expect(
    failure.getByText("Could not open broken.json.", { exact: true }),
  ).toBeVisible();
  await failure.getByRole("button", { name: "Details" }).click();
  await expect(
    failure.getByText(
      "Expected property name or '}' in JSON at position 1 (line 1 column 2)",
      { exact: true },
    ),
  ).toBeVisible();
  await failure.getByLabel("Dismiss", { exact: true }).click();
  await expect(failure).toHaveCount(0);
  const retry = page.waitForEvent("filechooser");
  await composer
    .getByLabel("Open Sketch document…", { exact: true })
    .press("Enter");
  await (await retry).setFiles({
    name: "drawing.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        atoms: [],
        bonds: [],
        annotations: [
          { kind: "text", x: 0, y: 0, label: { text: "Drawing", size: 0.4 } },
        ],
      }),
    ),
  });
  const clear = composer.getByText("Clear", { exact: true });
  await files.click();
  await clear.click();
  const confirm = composer
    .getByLabel("Clear the drawing?", { exact: true })
    .filter({ has: page.getByText("Clear drawing", { exact: true }) })
    .first();
  await confirm.getByText("Cancel", { exact: true }).click();
  await files.click();
  await clear.click();
  await confirm.getByText("Clear drawing", { exact: true }).click();
  await expect(clear).toHaveAttribute("disabled", "");
});

test("C7.3 empty structure and drawing previews expose their actions above the canvas", async ({
  page,
}) => {
  await page.goto("/?surface=preview");
  await page
    .getByRole("button", { name: "Open workbench", exact: true })
    .click();
  await expect(
    page.getByRole("toolbar", { name: "Viewer commands" }),
  ).toBeVisible();
  await openSketchPage(page, "?surface=preview");
  await page.getByRole("button", { name: "Open editor", exact: true }).click();
  await expect(
    page.getByLabel("Open Sketch document…", { exact: true }),
  ).toBeVisible();
});

async function markContrast(mark: Locator, theme: "light" | "dark") {
  await mark.evaluate((img: HTMLImageElement) => img.decode());
  const png = await mark.screenshot({ scale: "css" });
  return mark.evaluate(
    async (_, { data, theme }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Cannot sample product mark");
      context.drawImage(img, 0, 0);
      const pixels = context.getImageData(0, 0, img.width, img.height).data;
      const ink = theme === "light" ? [30, 74, 52] : [143, 199, 159];
      const background = Array.from(pixels.slice(0, 3));
      const luminance = (rgb: number[]) =>
        rgb.reduce((sum, c, i) => {
          const v = c / 255;
          return (
            sum +
            [0.2126, 0.7152, 0.0722][i] *
              (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          );
        }, 0);
      let painted = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (ink.every((v, k) => pixels[i + k] === v)) painted++;
      const [low, high] = [luminance(ink), luminance(background)].sort(
        (a, b) => a - b,
      );
      return { painted, contrast: (high + 0.05) / (low + 0.05) };
    },
    { data: png.toString("base64"), theme },
  );
}

for (const theme of ["light", "dark"] as const) {
  test(`C4.4 the ${theme} application mark has at least 3:1 contrast with the system set to the other mode`, async ({
    page,
  }) => {
    await page.emulateMedia({
      colorScheme: theme === "dark" ? "light" : "dark",
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Theme", exact: true }).click();
    await page
      .getByRole("menuitemradio", {
        name: theme === "dark" ? "Dark" : "Light",
        exact: true,
      })
      .click();
    for (const surface of [
      "workbench",
      "structure preview",
      "sketch editor",
      "sketch preview",
    ]) {
      if (surface === "structure preview") await page.goto("/?surface=preview");
      if (surface === "sketch editor") await openSketchPage(page);
      if (surface === "sketch preview")
        await openSketchPage(page, "?surface=preview");
      const mark = page.getByRole("img", {
        name: surface.startsWith("sketch") ? "MolVis Sketch" : "MolVis",
        exact: true,
      });
      const result = await markContrast(mark, theme);
      expect(result.painted, surface).toBeGreaterThan(0);
      expect(result.contrast, surface).toBeGreaterThanOrEqual(3);
    }
  });
}

test("C7.4 Sketch reports a failed document read in the composer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSketchPage(page);
  await page.evaluate((message) => {
    const read = File.prototype.text;
    File.prototype.text = function () {
      if (this.name === "denied.json")
        return Promise.reject(new Error(message));
      return read.call(this);
    };
  }, "Permission denied");
  const choose = page.waitForEvent("filechooser");
  await page.getByLabel("Open Sketch document…", { exact: true }).click();
  await (await choose).setFiles({
    name: "denied.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  const bar = page
    .getByRole("alert")
    .filter({ hasText: "Could not open denied.json." });
  await expect(
    bar.getByText("Could not open denied.json.", { exact: true }),
  ).toBeVisible();
  await bar.getByRole("button", { name: "Details" }).click();
  await expect(
    bar.getByText("Permission denied", { exact: true }),
  ).toBeVisible();
  await bar.getByLabel("Dismiss", { exact: true }).click();
  await expect(bar).toHaveCount(0);
});

for (const product of ["MolVis", "MolVis Sketch"] as const) {
  test(`C4.4 C7.4 ${product} preview shows its mark and reconnects from the toolbar`, async ({
    page,
    baseURL,
  }) => {
    const endpoint = new URL("/controller", baseURL);
    endpoint.protocol = "ws:";
    let accept = false;
    await page.routeWebSocket(endpoint.href, (socket) => {
      socket.onMessage((raw) => {
        const hello = JSON.parse(String(raw));
        if (hello.type !== "hello") return;
        expect(hello).toMatchObject({
          token: "preview-token",
          session: "figure",
        });
        if (accept) socket.send(JSON.stringify({ type: "ready" }));
        else socket.close({ code: 1013, reason: "Session already bound" });
      });
    });
    const query =
      "?" +
      new URLSearchParams({
        surface: "preview",
        ws_url: endpoint.href,
        token: "preview-token",
        session: "figure",
      });
    if (product === "MolVis") await page.goto(`/${query}`);
    else await openSketchPage(page, query);
    const mark = page.getByRole("img", { name: product, exact: true });
    await expect(mark).toBeVisible();
    await mark.evaluate((img: HTMLImageElement) => img.decode());
    const bar = page.getByRole("alert");
    const message =
      product === "MolVis"
        ? "Could not connect the structure preview."
        : "This preview is open in another window.";
    await expect(bar.getByText(message, { exact: true })).toBeVisible();
    await expect(bar.getByLabel("Dismiss", { exact: true })).toHaveCount(0);
    await bar.getByRole("button", { name: "Details" }).click();
    await expect(
      bar.getByText(
        product === "MolVis"
          ? "WebSocket closed before ready (code 1013, Session already bound)"
          : "Session already bound",
        { exact: true },
      ),
    ).toBeVisible();
    const reconnect = page
      .getByRole("toolbar")
      .getByRole("button", { name: "Reconnect" });
    accept = true;
    await reconnect.click();
    await expect(
      page.getByText(
        product === "MolVis"
          ? "Waiting for the structure…"
          : "Waiting for the drawing…",
      ),
    ).toBeVisible();
    await expect(reconnect).toHaveCount(0);
    await expect(bar).toHaveCount(0);
  });
}

test("C7.4 Sketch retries a fullscreen failure with its fullscreen toggle", async ({
  page,
}) => {
  await openSketchPage(page, "?surface=preview");
  await page.evaluate(() => {
    const request = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = () => {
      Element.prototype.requestFullscreen = request;
      return Promise.reject(new Error("Fullscreen permission denied"));
    };
  });
  const fullscreen = page
    .getByRole("toolbar")
    .getByLabel("Fullscreen", { exact: true });
  await fullscreen.click();
  const bar = page.getByRole("alert");
  const message = "Could not change fullscreen view.";
  await expect(bar.getByText(message, { exact: true })).toBeVisible();
  await expect(bar.getByLabel("Dismiss", { exact: true })).toHaveCount(0);
  await bar.getByRole("button", { name: "Details" }).click();
  await expect(bar.getByText("Fullscreen permission denied")).toBeVisible();
  await fullscreen.click();
  await expect(
    page.getByRole("toolbar").getByLabel("Exit fullscreen", { exact: true }),
  ).toBeVisible();
  await expect(bar).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`C9.2 custom atom text has legible ink on the ${colorScheme} Sketch canvas`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await openSketchPage(page);
    const composer = page.getByRole("region", {
      name: "Molecule sketch composer",
    });
    const board = composer.getByLabel("2D molecule sketch");
    const position = { x: 325, y: 225 };
    await composer.getByLabel("Atom (A)", { exact: true }).click();
    await board.click({ position });
    await composer.getByLabel("Select (V)", { exact: true }).click();
    await board.dblclick({ position });
    const editor = composer.getByRole("textbox", { name: "Atom label" });
    await editor.fill("Ar");
    const textContrast = () =>
      board.evaluate((element: HTMLCanvasElement, point) => {
        const ctx = element.getContext("2d");
        if (!ctx) throw new Error("Cannot read the drawing");
        const scale = element.width / element.getBoundingClientRect().width;
        const luminance = (pixels: Uint8ClampedArray, offset: number) => {
          const channel = (i: number) => {
            const value = pixels[offset + i] / 255;
            return value <= 0.04045
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          };
          return (
            channel(0) * 0.2126 + channel(1) * 0.7152 + channel(2) * 0.0722
          );
        };
        const paper = luminance(ctx.getImageData(2, 2, 1, 1).data, 0);
        const samples = ctx.getImageData(
          (point.x - 9) * scale,
          (point.y - 5) * scale,
          18 * scale,
          10 * scale,
        ).data;
        let ratio = 1;
        for (let i = 0; i < samples.length; i += 4) {
          const ink = luminance(samples, i);
          ratio = Math.max(
            ratio,
            (Math.max(paper, ink) + 0.05) / (Math.min(paper, ink) + 0.05),
          );
        }
        return ratio;
      }, position);
    await expect.poll(textContrast).toBeGreaterThanOrEqual(4.5);
    await editor.press("Enter");
    await expect(editor).toHaveCount(0);
    await expect.poll(textContrast).toBeGreaterThanOrEqual(4.5);
  });
}

test("C5.8 C6.1 the standalone Sketch editor paints both 3D pane icons", async ({
  page,
}) => {
  await openSketchPage(page);
  const toggle = page.getByLabel("Show 3D structure", { exact: true });
  const close = page.getByLabel("Close 3D structure", { exact: true });
  for (const control of [toggle, close]) {
    const painted = await control.evaluate(async (button) => {
      const icon = button.querySelector("[aria-hidden='true']");
      if (!icon) throw new Error("Missing command icon");
      const mask = getComputedStyle(icon).maskImage;
      const image = new Image();
      image.src = mask.slice(4, -1).replace(/^"|"$/g, "");
      await image.decode();
      return image.naturalWidth;
    });
    expect(painted).toBeGreaterThan(0);
    await control.click();
  }
  await expect(toggle).toBeFocused();
});

test("Sketch frames 01 and 02 · C4.1 C5.1 the tool options stay above the drawing and bracket edits are applied in its panel", async ({
  page,
}) => {
  await openSketchPage(page);
  const c = page.getByRole("region", { name: "Molecule sketch composer" });
  const theme = c.getByRole("button", { name: "Theme", exact: true });
  await theme.click();
  const menu = c.getByRole("menu", { name: "Theme", exact: true });
  const trigger = await theme.boundingBox();
  const popup = await menu.boundingBox();
  if (!trigger || !popup) throw Error("Missing theme menu");
  expect(popup.x + popup.width).toBeGreaterThanOrEqual(trigger.x);
  const themeErrors: Error[] = [];
  page.on("pageerror", (error) => themeErrors.push(error));
  await expect(
    menu.getByRole("menuitemradio", { name: "System" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "Dark" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  expect(themeErrors).toEqual([]);
  const options = c.getByRole("toolbar", { name: "Tool options" });
  const paper = c.getByLabel("2D molecule sketch");
  await c.getByLabel("Atom (A)", { exact: true }).click();
  const nitrogen = options.getByLabel("N", { exact: true });
  const tile = await nitrogen.boundingBox();
  if (!tile) throw Error("Missing element choice");
  expect(tile.width).toBeLessThanOrEqual(tile.height + 2);
  await options.getByRole("button", { name: "Drawing color" }).click();
  const colors = options.getByRole("dialog", { name: "Drawing color" });
  const hex = colors.getByRole("textbox", { name: "Hex color" });
  await expect(hex).toBeDisabled();
  await colors.getByLabel("Use element color", { exact: true }).press("Space");
  await expect(hex).toBeEnabled();
  await hex.fill("#a03651");
  await hex.press("Tab");
  await page.keyboard.press("Escape");
  const bond = c.getByLabel("Bond", { exact: true });
  const ring = c.getByLabel("Ring", { exact: true });
  const atom = c.getByLabel("Atom (A)", { exact: true });
  for (const tool of [bond, ring, atom]) {
    const bounds = await tool.boundingBox();
    const axis = await atom.boundingBox();
    if (!bounds || !axis) throw Error("Missing tool");
    expect(bounds.x + bounds.width / 2).toBeCloseTo(axis.x + axis.width / 2, 0);
  }
  await bond.press("Alt+ArrowDown");
  await expect(c.getByRole("menuitem", { name: "Bond order 1" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bond).toBeFocused();
  await options.getByLabel("N", { exact: true }).click();
  await expect(c.getByLabel("Atom (A)", { exact: true })).toHaveText("N");
  const box = await options.boundingBox();
  const drawing = await paper.boundingBox();
  if (!box || !drawing) throw Error("Missing drawing or options");
  // One row of options, sized to its content, above the drawing.
  expect(box.height).toBeLessThan(2 * tile.height);
  expect(box.y + box.height).toBeLessThanOrEqual(drawing.y + 1);
  await c.getByLabel("Repeat brackets", { exact: true }).click();
  await page.mouse.move(drawing.x + 150, drawing.y + 130);
  await page.mouse.down();
  await page.mouse.move(drawing.x + 310, drawing.y + 210, { steps: 5 });
  await page.mouse.up();
  const properties = c.getByRole("complementary", {
    name: "Bracket properties",
  });
  await expect(properties).toBeVisible();
  const corner = properties.getByRole("textbox", {
    name: "Top left",
    exact: true,
  });
  await corner.fill("R");
  await corner.press("Tab");
  await corner.focus();
  await properties.getByRole("button", { name: "Bold", exact: true }).click();
  await properties.getByRole("button", { name: "Italic", exact: true }).click();
  const font = properties.getByRole("combobox", { name: "Font", exact: true });
  const size = properties.getByRole("textbox", { name: "Size", exact: true });
  const fontBox = await font.boundingBox(),
    sizeBox = await size.boundingBox();
  if (!fontBox || !sizeBox) throw Error("Missing font fields");
  expect(fontBox.x + fontBox.width).toBeLessThan(sizeBox.x);
  await c.getByLabel("Figure properties", { exact: true }).click();
  await expect(properties).toBeHidden();
  await c.getByLabel("Figure properties", { exact: true }).click();
  await expect(corner).toHaveValue("R");
  await corner.focus();
  await page.evaluate(() =>
    Object.defineProperty(window, "showSaveFilePicker", { value: undefined }),
  );
  const download = page.waitForEvent("download");
  await c
    .getByRole("button", { name: "Save Sketch document", exact: true })
    .click();
  const saved = JSON.parse(
    await readFile(await (await download).path(), "utf8"),
  );
  expect(saved.annotations[0].cornerLabels.topLeft).toMatchObject({
    text: "R",
    bold: true,
    italic: false,
  });
  // Every tool's options fit the same row: the drawing below never moves.
  expect((await options.boundingBox())?.height).toBe(box.height);
});
