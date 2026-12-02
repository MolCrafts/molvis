import { expect, type Locator } from "@playwright/test";

/** C7.4, owner decision of 2026-12-02. Check both the reading order and painted row. */
export async function assertErrorLine(
  bar: Locator,
  message: string,
  dismissible: boolean,
) {
  await expect(bar).toBeVisible();
  const buttons = bar
    .locator("button, fluent-button")
    .filter({ visible: true });
  await expect(buttons).toHaveCount(dismissible ? 2 : 1);
  const disclosure = bar.getByRole("button", { name: "Details", exact: true });
  const corner = dismissible
    ? bar.getByLabel("Dismiss", { exact: true })
    : disclosure;
  if (dismissible) {
    await disclosure.press("Tab");
    await expect(corner).toBeFocused();
    await corner.press("Shift+Tab");
    await expect(disclosure).toBeFocused();
  }
  const box = await bar.boundingBox();
  const details = await disclosure.boundingBox();
  const last = await corner.boundingBox();
  if (!box || !details || !last) throw new Error("Missing error row");
  const padding = await bar.evaluate((el) => {
    const css = getComputedStyle(el);
    return parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
  });
  expect(box.height).toBeLessThanOrEqual(
    Math.max(40, details.height + padding + 2),
  );
  expect(last.x + last.width).toBeGreaterThan(box.x + box.width - 25);
  const sentence = await bounds(bar.getByText(message, { exact: true }));
  const middle = sentence.y + sentence.height / 2;
  for (const control of [details, last]) {
    expect(middle).toBeGreaterThanOrEqual(control.y);
    expect(middle).toBeLessThanOrEqual(control.y + control.height);
  }
  if (dismissible)
    expect(last.x).toBeGreaterThanOrEqual(details.x + details.width);
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Missing bounds for ${locator}`);
  return box;
}

export const longDiagnostic = Array.from({ length: 60 }, (_, i) =>
  i === 0 ? "unbroken".repeat(300) : `Diagnostic line ${i + 1}`,
).join("\n");

async function assertBarPadding(bar: Locator) {
  const padding = await bar.evaluate((el) => {
    const css = getComputedStyle(el);
    return {
      top: css.paddingTop,
      bottom: css.paddingBottom,
      expected: css.getPropertyValue("--spacingVerticalXS").trim(),
    };
  });
  expect([padding.top, padding.bottom]).toEqual([
    padding.expected,
    padding.expected,
  ]);
}

async function assertScrollableDiagnostic(text: Locator, growth: number) {
  await expect(text).toContainText("Diagnostic line 60");
  const metrics = await text.evaluate((diagnostic) => {
    const css = getComputedStyle(diagnostic);
    for (
      let el: Element | null = diagnostic;
      el && el.getAttribute("role") !== "alert";
      el =
        el.assignedSlot ??
        el.parentElement ??
        (el.getRootNode() as ShadowRoot).host
    ) {
      if (
        el.scrollHeight > el.clientHeight &&
        ["auto", "scroll"].includes(getComputedStyle(el).overflowY)
      ) {
        el.scrollTop = el.scrollHeight;
        const viewport = el.getBoundingClientRect();
        const result = {
          height: viewport.height,
          limit: 8 * parseFloat(css.lineHeight),
          gap: parseFloat(css.getPropertyValue("--spacingVerticalXS")),
          scrollTop: el.scrollTop,
          lastLineBottom:
            diagnostic.getBoundingClientRect().bottom - viewport.top,
        };
        el.scrollTop = 0;
        return result;
      }
    }
    throw new Error(
      "The diagnostic has no vertical scroll region inside the alert",
    );
  });
  expect(metrics.height).toBeLessThanOrEqual(metrics.limit + 1);
  expect(growth).toBeLessThanOrEqual(metrics.limit + metrics.gap + 1);
  expect(metrics.scrollTop).toBeGreaterThan(0);
  expect(metrics.lastLineBottom).toBeGreaterThan(0);
  expect(metrics.lastLineBottom).toBeLessThanOrEqual(metrics.height + 1);
}

/** C7.4. The disclosure adds a row below four stationary first-row items. */
export async function assertDisclosureLayout(
  bar: Locator,
  message: string,
  diagnostic: RegExp,
  { checkScroll = false } = {},
) {
  const header = bar.getByRole("button", { name: "Details", exact: true });
  const sentence = bar.getByText(message, { exact: true });
  const dismiss = bar.getByLabel("Dismiss", { exact: true });
  const native = await bar.evaluate(
    (el) => el.localName === "fluent-message-bar",
  );
  const icon = bar
    .locator(native ? '[aria-hidden="true"]' : "svg")
    .filter({ visible: true })
    .first();
  const chevron = native
    ? bar.locator("fluent-accordion-item svg").filter({ visible: true })
    : header.locator("svg");
  const labelRight = await bar
    .getByText("Details", { exact: true })
    .evaluate((el) => {
      const text = Array.from(el.childNodes).find(
        (node) =>
          node.nodeType === Node.TEXT_NODE &&
          node.textContent?.trim() === "Details",
      );
      if (!text) throw new Error("Missing disclosure label");
      const range = document.createRange();
      range.selectNodeContents(text);
      return range.getBoundingClientRect().right;
    });
  expect((await bounds(chevron)).x).toBeGreaterThanOrEqual(labelRight - 1);
  const items = [icon, sentence, header];
  if (await dismiss.count()) items.push(dismiss);
  await assertBarPadding(bar);
  const closed = await bounds(bar);
  const before = await Promise.all(items.map(bounds));
  await header.press("Enter");
  await expect(header).toBeFocused();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  const text = bar.getByText(diagnostic);
  await expect(text).toBeVisible();
  await text.evaluate(async (el) => {
    const root = el.closest('[role="alert"]');
    await Promise.all(
      root?.getAnimations({ subtree: true }).map((a) => a.finished) ?? [],
    );
  });
  await assertBarPadding(bar);
  if (checkScroll)
    await assertScrollableDiagnostic(
      text,
      (await bounds(bar)).height - closed.height,
    );
  const after = await Promise.all(items.map(bounds));
  for (const [i, box] of before.entries()) {
    for (const key of ["x", "y", "width", "height"] as const) {
      expect(
        Math.abs(after[i][key] - box[key]),
        `first-row item ${i} ${key}`,
      ).toBeLessThanOrEqual(1);
    }
  }
  expect(Math.abs((await bounds(text)).x - before[1].x)).toBeLessThanOrEqual(1);
  const geometry = await text.evaluate((el) => {
    const css = getComputedStyle(el);
    return {
      font: css.fontFamily,
      size: css.fontSize,
      caption: css.getPropertyValue("--fontSizeBase200").trim(),
      fits: el.scrollWidth <= el.clientWidth + 1,
    };
  });
  expect(geometry.font).toMatch(/mono|consolas/i);
  expect(geometry.size).toBe(geometry.caption);
  expect(geometry.fits).toBe(true);
  await header.press("Enter");
  await expect(header).toBeFocused();
  await expect(text).toBeHidden();
}
