import { expect, type Locator, type Page, test } from "@playwright/test";
import type { mountMolvisApp } from "../src/lib/mount";
import { accessibilityViolations } from "./axe";
import { loadWater } from "./structure";

// Chromium exposes FAST's ElementInternals roles to assistive technology.
// Playwright's DOM role query omits these implicit custom-element roles.
async function nativeControl(
  page: Page,
  role: string,
  name: string,
  element: Locator,
) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await expect
      .poll(async () => {
        const { nodes } = await cdp.send("Accessibility.getFullAXTree");
        return nodes.some(
          (node) =>
            !node.ignored &&
            node.role?.value === role &&
            node.name?.value === name,
        );
      })
      .toBe(true);
  } finally {
    await cdp.detach();
  }
  return element;
}

async function sketch(page: Page) {
  await page.getByRole("tab", { name: "Edit (3)", exact: true }).click();
  await page
    .getByRole("button", { name: "Sketch", exact: true })
    .press("Enter");
  return page.getByRole("region", { name: "Molecule sketch composer" });
}

async function keyboardControls(page: Page, composer: Locator) {
  const inlineRing = composer.getByLabel("Ring", { exact: true });
  const ring = await nativeControl(page, "button", "Ring", inlineRing);
  await ring.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(ring).toBeFocused();
  expect(
    await ring.evaluate(
      (el) =>
        el.matches(":focus-visible") ||
        !!el.shadowRoot?.querySelector(":focus-visible"),
    ),
  ).toBe(true);
  await ring.press("Enter");
  await expect(ring).toHaveAttribute("pressed", "");
  const size = await nativeControl(
    page,
    "button",
    "5-membered ring",
    composer.getByText("5-membered ring", { exact: true }),
  );
  await size.press("Enter");
  await expect(size).toHaveAttribute("pressed", "");
  const view = await nativeControl(
    page,
    "button",
    "Camera view",
    page.getByLabel("Camera view", { exact: true }),
  );
  await view.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(view).toBeFocused();
  expect(
    await view.evaluate(
      (el) =>
        el.matches(":focus-visible") ||
        !!el.shadowRoot?.querySelector(":focus-visible"),
    ),
  ).toBe(true);
  await view.press("Enter");
  const orthographic = await nativeControl(
    page,
    "menuitem",
    "Orthographic",
    page.getByText("Orthographic", { exact: true }),
  );
  await page.keyboard.press("ArrowDown");
  await expect(orthographic).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(view).toBeFocused();
  await expect(view).toHaveText("Orthographic");
}

for (const theme of ["dark", "light"] as const) {
  test(`C8.1 C8.2 stage controls and sketch editor in ${theme} mode`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(
      theme === "dark"
        ? { width: 2560, height: 1291 }
        : { width: 1440, height: 900 },
    );
    await page.emulateMedia({ colorScheme: theme });
    await loadWater(page, baseURL);
    const camera = await nativeControl(
      page,
      "button",
      "Camera view",
      page.getByLabel("Camera view", { exact: true }),
    );
    const box = await camera.boundingBox();
    if (!box) throw new Error("Missing projection control");
    const sample = await page.screenshot({
      clip: {
        x: box.x - 2,
        y: box.y,
        width: box.width + 2,
        height: box.height,
      },
      scale: "css",
    });
    const contrast = await camera.evaluate(async (button, png) => {
      const label = button.shadowRoot?.querySelector("[part=content]");
      const chevron = button.shadowRoot?.querySelector("svg path");
      if (!label || !chevron)
        throw new Error("Missing projection label or chevron");
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) throw new Error("Cannot sample the stage");
      ctx.drawImage(image, 0, 0);
      const canvas = Array.from(
        ctx.getImageData(0, Math.floor(image.height / 2), 1, 1).data,
      ).slice(0, 3);
      const luminance = (rgb: number[]) =>
        rgb
          .map((x) => x / 255)
          .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
          .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
      const surface = luminance(canvas);
      const ratio = (ink: string) => {
        const channels = ink.match(/[\d.]+/g);
        if (!channels) throw new Error(`Invalid ink color: ${ink}`);
        const value = luminance(channels.map(Number));
        return (
          (Math.max(value, surface) + 0.05) / (Math.min(value, surface) + 0.05)
        );
      };
      return {
        fill: getComputedStyle(button).backgroundColor,
        border: getComputedStyle(button).borderTopColor,
        label: ratio(getComputedStyle(label).color),
        chevron: ratio(getComputedStyle(chevron).fill),
      };
    }, sample.toString("base64"));
    expect(contrast.fill).toBe("rgba(0, 0, 0, 0)");
    expect(contrast.border).toBe("rgba(0, 0, 0, 0)");
    expect(contrast.label).toBeGreaterThanOrEqual(4.5);
    expect(contrast.chevron).toBeGreaterThanOrEqual(3);
    await camera.press("Enter");
    await expect(
      page.getByLabel("Stage commands", { exact: true }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    const composer = await sketch(page);
    await keyboardControls(page, composer);
    expect(await accessibilityViolations(page)).toEqual([]);
  });
}

test("C5.2 C5.3 sketch commands and their overflow menu stay accessible in the panel and pop-out", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  const composer = await sketch(page);
  const tools = composer.getByRole("toolbar", { name: "Edit", exact: true });
  await expect(
    tools.getByLabel("Open Sketch document…", { exact: true }),
  ).toBeVisible();
  await tools
    .getByRole("button", { name: "More sketch commands" })
    .press("Enter");
  await expect(
    tools.getByRole("menu", { name: "More sketch commands" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const linked = composer.getByRole("region", { name: "3D structure editor" });
  await tools.getByLabel("Show 3D structure", { exact: true }).click();
  await expect(linked.getByRole("heading", { name: "3D" })).toBeVisible();
  const scene = linked.getByRole("img", { name: "3D molecular structure" });
  await expect(scene).toBeInViewport();
  expect((await scene.boundingBox())?.height).toBeGreaterThan(24);
  await linked.getByLabel("Close 3D structure", { exact: true }).click();
  await expect(linked).toBeHidden();
  await composer.getByRole("button", { name: "Pop out sketch" }).click();
  await expect(tools.getByLabel(/^Undo \(.*Z\)$/)).toBeVisible();
  await expect(
    tools.getByLabel("Export image…", { exact: true }),
  ).toBeVisible();
});

test("C2.6 native sketch and stage controls remain operable in forced colors", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await loadWater(page, baseURL);
  await keyboardControls(page, await sketch(page));
});

test("C2.5 native controls register once and follow the page theme across notebook mounts", async ({
  page,
  baseURL,
}) => {
  await page.addInitScript(() => {
    const define = CustomElementRegistry.prototype.define;
    CustomElementRegistry.prototype.define = function (
      name,
      definition,
      options,
    ) {
      if (name.startsWith("fluent-")) performance.mark(`define:${name}`);
      return define.call(this, name, definition, options);
    };
  });
  await page.emulateMedia({ colorScheme: "light" });
  await loadWater(page, baseURL);
  await sketch(page);
  const mount = await page.evaluateHandle(() => {
    const cell = document.createElement("section");
    cell.setAttribute("aria-label", "Notebook cell");
    cell.style.height = "700px";
    document.body.append(cell);
    return (
      window as Window & { MolvisApp: { mount: typeof mountMolvisApp } }
    ).MolvisApp.mount(cell);
  });
  const notebook = page.getByRole("region", { name: "Notebook cell" });
  await notebook.getByRole("tab", { name: "Edit (3)", exact: true }).click();
  await notebook
    .getByRole("button", { name: "Sketch", exact: true })
    .press("Enter");
  const roots = [
    notebook.getByLabel("Camera view", { exact: true }),
    notebook.getByLabel("Ring", { exact: true }),
  ];
  const colors = (root: Locator) =>
    root.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--colorNeutralBackground1").trim(),
    );
  for (const root of roots)
    await expect.poll(() => colors(root)).toBe("#ffffff");
  await notebook.getByRole("button", { name: "Theme", exact: true }).click();
  await notebook.getByRole("menuitemradio", { name: "Dark" }).click();
  for (const root of roots)
    await expect.poll(() => colors(root)).toBe("#292929");
  const definitions = await page.evaluate(() =>
    performance
      .getEntriesByType("mark")
      .filter((entry) => entry.name.startsWith("define:fluent-"))
      .map((entry) => entry.name.slice("define:".length)),
  );
  expect(definitions).toContain("fluent-toggle-button");
  expect(definitions).toContain("fluent-menu-item");
  expect(new Set(definitions).size).toBe(definitions.length);
  await mount.evaluate((app) => app.dispose());
});

test("C5.1 C8.2 the native bond mapping dialog returns the chosen endpoint columns", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Settings", exact: true }),
  ).toBeVisible();
  const host = await page.evaluateHandle(() => {
    const cell = document.createElement("section");
    cell.style.height = "700px";
    document.body.append(cell);
    let complete!: (value: unknown) => void;
    const result = new Promise((resolve) => {
      complete = resolve;
    });
    const mount = (
      window as Window & { MolvisApp: { mount: typeof mountMolvisApp } }
    ).MolvisApp.mount(cell, {
      onAppChange(app) {
        if (app)
          void app.gui
            .pickBondMapping("bonds.xyz", ["first", "second", "third"])
            .then(complete);
      },
    });
    return { mount, result };
  });
  const dialog = page.getByRole("dialog", {
    name: "Which columns are the bond endpoints?",
  });
  await expect(dialog).toBeVisible();
  const field = page.getByRole("combobox", {
    name: "Second endpoint (atomj)",
    exact: true,
  });
  await field.press("t");
  await field.press("Enter");
  await page.getByText("Map bonds", { exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(await host.evaluate((handle) => handle.result)).toEqual({
    atomiSource: "first",
    atomjSource: "third",
    offset: 0,
  });
  await host.evaluate((handle) => handle.mount.dispose());
});
