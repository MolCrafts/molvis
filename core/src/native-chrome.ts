declare const MOLVIS_PRODUCT_MARK_URL: string;
export const productMarkUrl = MOLVIS_PRODUCT_MARK_URL;

export function productMark(name: string): HTMLElement {
  void import("@fluentui/web-components/tooltip/define.js");
  const mark = document.createElement("span");
  mark.style.display = "inline-flex";
  const image = document.createElement("img");
  image.id = `molvis-mark-${crypto.randomUUID()}`;
  image.src = productMarkUrl;
  image.style.colorScheme = "var(--molvis-mark-color-scheme)";
  image.alt = name;
  image.width = image.height = 24;
  const tip = document.createElement("fluent-tooltip");
  tip.popover = "hint";
  tip.setAttribute("anchor", image.id);
  tip.textContent = name;
  mark.append(image, tip);
  return mark;
}

/** Standalone native views reserve their own header above the canvas. */
export function productHeader(): HTMLElement {
  const header = document.createElement("header");
  header.style.cssText =
    "display:flex;align-items:center;padding-inline:var(--spacingHorizontalS);height:40px";
  header.append(productMark("MolVis"));
  return header;
}

/** Present the diagnostic on demand inside the same themed host as the failed operation. */
export function errorBar(
  summary: string,
  detail: string,
  { dismiss, explanation }: { dismiss?: () => void; explanation?: string } = {},
): HTMLElement {
  void import("@fluentui/web-components/message-bar/define.js");
  void import("@fluentui/web-components/button/define.js");
  const bar = document.createElement("fluent-message-bar");
  bar.setAttribute("role", "alert");
  bar.setAttribute("intent", "error");
  bar.setAttribute("layout", "multiline");
  bar.style.cssText = `
    grid-template: "body actions" auto / minmax(0, 1fr) 0;
    padding-block: var(--spacingVerticalXS);
    overflow-wrap: anywhere;
  `;
  // The accordion's public heading and content parts participate in the same grid.
  const layout = document.createElement("div");
  layout.className = "molvis-error-layout";
  layout.style.cssText = `
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
  `;
  const style = document.createElement("style");
  style.textContent = `
    .molvis-error-layout fluent-accordion-item::part(heading) { grid-area: 1 / 3; }
    .molvis-error-layout fluent-accordion-item::part(content) {
      grid-area: 2 / 2 / 3 / -1;
      min-width: 0;
      margin: var(--spacingVerticalXS) 0 0;
      max-height: calc(8 * var(--lineHeightBase200));
      overflow-y: auto;
      user-select: text;
    }
  `;
  const icon = document.createElement("span");

  icon.setAttribute("aria-hidden", "true");
  icon.style.cssText =
    "grid-area:1/1;margin-inline-end:var(--spacingHorizontalS);width:20px;height:20px;background:var(--colorStatusDangerForeground1)";
  icon.style.maskImage = `url("${new URL("@fluentui/svg-icons/icons/error_circle_20_filled.svg?inline", import.meta.url).href}")`;
  void import("@fluentui/web-components/accordion/define.js");
  void import("@fluentui/web-components/accordion-item/define.js");
  const accordion = document.createElement("fluent-accordion");
  accordion.style.display = "contents";
  const item = document.createElement("fluent-accordion-item");
  item.setAttribute("size", "small");
  item.setAttribute("marker-position", "end");
  item.style.display = "contents";
  const heading = document.createElement("span");
  heading.slot = "heading";
  heading.textContent = "Details";
  item.append(heading);
  if (explanation) {
    const hint = document.createElement("div");
    hint.style.marginBlockEnd = "var(--spacingVerticalXS)";
    hint.textContent = explanation;
    item.append(hint);
  }
  const text = document.createElement("div");
  text.style.cssText =
    "font:var(--fontSizeBase200)/var(--lineHeightBase200) var(--fontFamilyMonospace);white-space:pre-wrap;overflow-wrap:anywhere";
  text.textContent = detail;
  item.append(text);
  accordion.append(item);
  const sentence = document.createElement("span");
  sentence.style.gridArea = "1 / 2";
  sentence.textContent = summary;
  layout.append(style, icon, sentence, accordion);
  bar.append(layout);
  if (dismiss) {
    const close = document.createElement("fluent-button");
    close.style.gridArea = "1 / 4";
    close.setAttribute("icon-only", "");
    close.setAttribute("aria-label", "Dismiss");
    close.setAttribute("appearance", "transparent");
    close.setAttribute("size", "small");
    const glyph = document.createElement("span");
    glyph.style.cssText = "width:16px;height:16px;background:currentColor";
    glyph.style.maskImage = `url("${new URL("@fluentui/svg-icons/icons/dismiss_16_regular.svg?inline", import.meta.url).href}")`;
    close.append(glyph);
    close.addEventListener("click", dismiss);
    layout.append(close);
  }
  return bar;
}
