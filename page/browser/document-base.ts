import { expect, type Locator } from "@playwright/test";

export function appearance(locator: Locator) {
  return locator.evaluate((element) => {
    const css = getComputedStyle(element);
    return {
      family: css.fontFamily,
      color: css.color,
      background: css.backgroundColor,
      brand: css.getPropertyValue("--colorBrandBackground").trim(),
    };
  });
}

export async function assertDocumentBase(base: Locator) {
  const reset = await base.evaluate((element) => {
    const probe = element.ownerDocument.createElement("div");
    probe.innerHTML =
      "<ol><li>one</li></ol><ul><li>two</li></ul><menu><li>three</li></menu><fieldset><legend>Units</legend></fieldset><dl><dt>Unit</dt><dd>nm</dd></dl><h2>Distance</h2><p>Value</p>";
    (element.shadowRoot ?? element).append(probe);
    const css = (selector: string) => {
      const match = probe.querySelector(selector);
      if (!match) throw new Error(selector);
      return getComputedStyle(match);
    };
    const inherited = getComputedStyle(probe);
    const measured = {
      lists: ["ol", "ul", "menu"].map((tag) => [
        css(`${tag} li`).listStyleType,
        css(tag).paddingInlineStart,
        css(tag).margin,
      ]),
      fieldset: [
        css("fieldset").borderStyle,
        css("fieldset").padding,
        css("fieldset").margin,
      ],
      definition: [css("dl").margin, css("dd").marginInlineStart],
      heading: [
        css("h2").margin,
        css("h2").fontSize === inherited.fontSize,
        css("h2").fontWeight === inherited.fontWeight,
      ],
      paragraph: css("p").margin,
    };
    probe.remove();
    return measured;
  });
  expect(reset).toEqual({
    lists: Array.from({ length: 3 }, () => ["none", "0px", "0px"]),
    fieldset: ["none", "0px", "0px"],
    definition: ["0px", "0px"],
    heading: ["0px", true, true],
    paragraph: "0px",
  });
}
