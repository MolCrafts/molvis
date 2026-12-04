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
