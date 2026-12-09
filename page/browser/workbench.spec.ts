import { fluentProviderClassNames } from "@fluentui/react-components";
import { expect, type Page, test } from "@playwright/test";
import type { mountMolvisApp } from "../src/lib/mount";
import { accessibilityViolations } from "./axe";
import { appearance, assertDocumentBase } from "./document-base";

const settings = (page: Page) =>
  page.getByRole("button", { name: "Settings", exact: true });
async function open(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(settings(page)).toBeVisible();
}

test("C2.1 C2.3 one page provider follows the system until the user chooses a mode", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page);
  const provider = page.locator(`#root .${fluentProviderClassNames.root}`);
  await expect(provider).toHaveCount(1);
  await expect(provider).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(provider).toHaveCSS("background-color", "rgb(41, 41, 41)");
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Light", exact: true }).click();
  await expect(provider).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.reload();
  await expect(provider).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("C3.7 the empty document, bare elements and open dialog follow the root provider across mode changes", async ({
  page,
}) => {
  await open(page);
  const provider = page.locator(`#root .${fluentProviderClassNames.root}`);
  const body = page.locator("body");
  for (const mode of ["light", "dark"] as const) {
    await page.setViewportSize(
      mode === "light"
        ? { width: 1440, height: 900 }
        : { width: 2560, height: 1291 },
    );
    await page.emulateMedia({ colorScheme: mode });
    await expect(provider).toHaveCSS(
      "background-color",
      mode === "dark" ? "rgb(41, 41, 41)" : "rgb(255, 255, 255)",
    );
    const theme = await appearance(provider);
    expect(theme.family).toContain("Segoe UI");
    expect(theme.brand).not.toBe("");
    expect(await appearance(body)).toEqual(theme);
    await assertDocumentBase(body);
    await page.keyboard.press("ControlOrMeta+Shift+P");
    const trigger = page.getByRole("option", { name: /Reset MolVis…/ });
    const opener = await appearance(trigger);
    await trigger.click();
    const dialog = page.getByRole("alertdialog", { name: "Reset MolVis" });
    const paragraph = dialog.getByText(/^Erase stored data/);
    await expect(paragraph).toBeVisible();
    const text = await appearance(paragraph);
    expect(text.family).toBe(theme.family);
    expect(text.family).toBe(opener.family);
    expect(text.color).toBe(theme.color);
    expect(text.brand).toBe(opener.brand);
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
  await page.locator("#root").evaluate((element) => element.remove());
  await expect(body).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("C5.1 C8.2 C8.3 keyboard settings edits commit on Enter and blur and return focus", async ({
  page,
}) => {
  await open(page);
  await settings(page).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Camera", exact: true }).click();
  const value = dialog.getByRole("spinbutton", { name: "Camera rotate speed" });
  await value.fill("777");
  await value.press("Enter");
  await expect(value).toHaveValue("775");
  await value.fill("851");
  await value.press("Tab");
  await expect(value).toHaveValue("850");
  const next = dialog.getByRole("spinbutton", { name: "Camera pan speed" });
  await expect(next).toBeFocused();
  await expect
    .poll(() =>
      next.evaluate(
        (n) =>
          !!n.closest("[data-fui-focus-visible]") ||
          n.matches(":focus-visible"),
      ),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(settings(page)).toBeFocused();
  await settings(page).press("Enter");
  await dialog.getByRole("button", { name: "Camera", exact: true }).click();
  await expect(value).toHaveValue("850");
});

test("C1.4 C2.1 C8.2 bottom panel shares the host Fluent theme, restores its keyboard-resized split and preserves plugin drafts across tabs", async ({
  page,
  baseURL,
}) => {
  await page.route("**/panel-fixture/molvis.plugin.json", (r) =>
    r.fulfill({
      json: {
        id: "test.panels",
        name: "Panel fixture",
        version: "1.0.0",
        molvis: "^0.4.0",
        entry: "plugin.js",
      },
    }),
  );
  await page.route("**/panel-fixture/plugin.js", (r) =>
    r.fulfill({
      contentType: "text/javascript",
      body: `
    const modules = globalThis.__MOLVIS_PLUGIN_HOST_MODULES__;
    const React = modules["react"].default;
    const {Input,useThemeClassName} = modules["@fluentui/react-components"];
    export default {id:"test.panels", activate(api) {
      for (const title of ["Notes","Results"]) api.panels.register({
        id:title.toLowerCase(), title, position:"bottom",
        render: () => React.createElement(Input, {"aria-label":title+" draft", placeholder:useThemeClassName() ? "Host theme connected" : "Missing host theme"})
      });
    }};
  `,
    }),
  );
  await open(
    page,
    `?plugins=${encodeURIComponent(`${baseURL}/panel-fixture/`)}`,
  );
  const action = async (name: string) => {
    await page.getByRole("button", { name: "More commands" }).click();
    await page.getByRole("menuitem", { name }).click();
  };
  await action("Open bottom panel");
  const draft = page.getByRole("textbox", { name: "Notes draft" });
  await expect(draft).toHaveAttribute("placeholder", "Host theme connected");
  const panelBackground = () =>
    draft.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--colorNeutralBackground1").trim(),
    );
  const originalBackground = await panelBackground();
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page
    .getByRole("menuitemradio", {
      name: originalBackground === "#ffffff" ? "Dark" : "Light",
    })
    .click();
  await expect.poll(panelBackground).not.toBe(originalBackground);
  await draft.fill("Keep this note");
  await page.getByRole("tab", { name: "Results", exact: true }).click();
  await page.getByRole("tab", { name: "Notes", exact: true }).click();
  await expect(draft).toHaveValue("Keep this note");
  const separator = page.getByRole("separator", {
    name: "Resize bottom panel",
  });
  const height = () =>
    separator.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const bounds = await separator.boundingBox();
  if (!bounds) throw new Error("Bottom separator has no bounds");
  const center = bounds.x + bounds.width / 2;
  const top = await height();
  await page.mouse.move(center, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(center, bounds.y - 35, { steps: 5 });
  await page.mouse.up();
  await expect.poll(height).toBeLessThan(top);
  const initial = await height();
  await separator.press("ArrowUp");
  await expect.poll(height).toBeLessThan(initial);
  const resized = await height();
  await action("Close bottom panel");
  await action("Open bottom panel");
  await expect.poll(height).toBe(resized);
  await page.reload();
  await action("Open bottom panel");
  await expect.poll(height).toBe(resized);
});

for (const theme of ["light", "dark"] as const) {
  test(`C8.1 main screen and settings meet WCAG 2.1 AA in ${theme} mode`, async ({
    page,
  }) => {
    await page.setViewportSize(
      theme === "dark"
        ? { width: 2560, height: 1291 }
        : { width: 1440, height: 900 },
    );
    await page.emulateMedia({ colorScheme: theme });
    await open(page);
    await expect(
      page.getByRole("tab", { name: "View (1)", exact: true }),
    ).toBeEnabled();
    expect(await accessibilityViolations(page)).toEqual([]);
    await settings(page).click();
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await open(page, "?demo=1");
    await expect(
      page.getByText("Dopamine", { exact: true }).first(),
    ).toBeVisible();
    const image = test.info().outputPath(`viewer-${theme}.png`);
    await page.screenshot({ path: image });
    await test.info().attach(`Viewer in ${theme} mode`, {
      path: image,
      contentType: "image/png",
    });
  });
}

test("C2.4 C3.7 a notebook menu and dialog open inside its shadow root with the host theme", async ({
  page,
}) => {
  await page.route(/\/$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text())
        .replace(/<link[^>]+document\.css[^>]*>/, "")
        .replace('id="root"', 'id="cell" style="height:80vh;width:95vw"')
        .replace("</body>", '<main id="root">Notebook document</main></body>'),
    });
  });
  await page.goto("/");
  await page.waitForFunction(
    () => !!(window as Window & { MolvisApp?: unknown }).MolvisApp,
  );
  await expect(page.getByRole("main", { name: "" })).toHaveText(
    "Notebook document",
  );
  const outer = await appearance(page.locator("body"));
  const mounted = await page.evaluateHandle(() => {
    const host = document.getElementById("cell");
    if (!host) throw new Error("Notebook cell is missing");
    host.style.colorScheme = "dark";
    return (
      window as Window & { MolvisApp: { mount: typeof mountMolvisApp } }
    ).MolvisApp.mount(host);
  });
  await page.getByRole("button", { name: "More commands" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Open URL…" })).toBeVisible();
  expect(
    await menu.evaluate((el) => (el.getRootNode() as ShadowRoot).host.id),
  ).toBe("cell");
  expect(
    await menu.evaluate((el) =>
      getComputedStyle(el)
        .getPropertyValue("--colorNeutralBackground1")
        .trim()
        .toLowerCase(),
    ),
  ).toBe("#292929");
  await page.keyboard.press("Escape");
  await settings(page).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  expect(
    await dialog.evaluate((el) => (el.getRootNode() as ShadowRoot).host.id),
  ).toBe("cell");
  await expect(dialog).toHaveCSS("background-color", "rgb(41, 41, 41)");
  const cell = page.locator("#cell");
  expect(await appearance(cell)).toEqual(
    await appearance(cell.locator(`.${fluentProviderClassNames.root}`).first()),
  );
  await assertDocumentBase(cell);
  await cell.evaluate((el) => {
    el.style.colorScheme = "light";
  });
  await expect(dialog).toHaveCSS("background-color", "rgb(255, 255, 255)");
  expect(await appearance(page.locator("body"))).toEqual(outer);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(settings(page)).toBeFocused();
  await mounted.evaluate((handle) => handle.dispose());
  expect(
    await page
      .locator("#cell")
      .evaluate((el) => [
        el.shadowRoot?.childNodes.length,
        el.shadowRoot?.adoptedStyleSheets.length,
      ]),
  ).toEqual([0, 0]);
});

test("C4.3 settings remain usable at 200% zoom", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    document.documentElement.style.zoom = "2";
  });
  await settings(page).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Graphics", exact: true }).click();
  await expect(
    dialog.getByRole("spinbutton", { name: "Render scale" }),
  ).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(settings(page)).toBeFocused();
});
