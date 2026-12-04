import type { Button } from "@fluentui/web-components/button/class.js";
import type { Dropdown } from "@fluentui/web-components/dropdown/class.js";
import type { TextInput } from "@fluentui/web-components/text-input/class.js";
import {
  type CropBounds,
  contentBounds,
  loadImage,
} from "@molcrafts/molvis-core/image-crop";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import {
  type EXPORT_FORMATS,
  encodeImageExport,
  imageExportFormat,
  inscribeAspect,
} from "../export/image_encode";
import { sketchDialog, sketchField } from "./sketch_dialog";
import { sketchValue } from "./value_field";

type Format = keyof typeof EXPORT_FORMATS;
export function showSketchExport(
  host: HTMLElement,
  suggestedName: string,
  snapshot: () => string,
  save: (blob: Blob, filename: string) => Promise<void>,
) {
  const { dialog, body, action } = sketchDialog(host, "Export image");
  const controls = document.createElement("div");
  controls.className = "molvis-figure-style";
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Crop and preview");
  const control = (name: string) => {
    const button = document.createElement("fluent-button") as Button;
    button.textContent = name;
    button.setAttribute("size", "small");
    controls.append(button);
    return button;
  };
  const auto = control("Auto crop");
  const manual = control("Manual crop");
  const reset = control("Clear crop");
  const fit = control("Fit view and refresh capture");
  const alpha = control("Transparent background");
  const lock = control("Lock aspect ratio");
  const size = document.createElement("output");
  const preview = document.createElement("div");
  preview.className = "molvis-export-surface";
  const picture = document.createElement("div");
  picture.className = "molvis-export-preview";
  const frameElement = document.createElement("div");
  frameElement.className = "molvis-export-crop";
  frameElement.tabIndex = 0;
  frameElement.setAttribute("role", "button");
  frameElement.setAttribute(
    "aria-label",
    "Crop frame. Arrow keys move. Alt and arrow keys resize.",
  );
  const displayImage = document.createElement("img");
  displayImage.alt = "Image being exported";
  displayImage.draggable = false;
  picture.append(displayImage, frameElement);
  preview.append(picture);
  const fields = document.createElement("div");
  fields.className = "molvis-figure-fields";
  const number = (name: string, max: number) => {
    const input = sketchValue(name, "1", "number", 1, max);
    fields.append(sketchField(name, input));
    return input;
  };
  const width = number("Output width in pixels", 8192);
  const height = number("Output height in pixels", 8192);
  const dpi = number("Output DPI", 2400);
  const format = document.createElement("fluent-dropdown") as Dropdown;
  format.setAttribute("appearance", "transparent");
  const list = document.createElement("fluent-listbox");
  for (const [id, name] of Object.entries({
    png: "PNG",
    svg: "SVG",
    jpg: "JPEG",
    webp: "WebP",
  })) {
    const option = document.createElement("fluent-option");
    option.setAttribute("value", id);
    option.textContent = name;
    option.toggleAttribute(
      "selected",
      id === (imageExportFormat(suggestedName) ?? "png"),
    );
    list.append(option);
  }
  format.append(list);
  const filename = document.createElement("fluent-text-input") as TextInput;
  filename.setAttribute("appearance", "underline");
  fields.append(
    sketchField("File format", format),
    sketchField("Filename", filename),
  );
  const failure = document.createElement("div");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const download = action("Save image", () => storeImage(), true);
  body.append(controls, size, preview, fields, status, failure);
  let image: HTMLImageElement | undefined;
  let source: string | undefined;
  let mode = "none";
  let crop: CropBounds | null = null;
  let transparent = false;
  let aspectLocked = true;
  let aspect = 1;
  let busy = false;
  let drag: {
    id: number;
    start: { x: number; y: number };
    original: CropBounds;
    move: boolean;
    initialMode: string;
    initialCrop: CropBounds | null;
  } | null = null;
  dialog.setAttribute("aria-label", "Export image");
  dpi.value = "96";
  filename.value = suggestedName;
  displayImage.hidden = true;
  const dimension = (input: TextInput) => Math.round(Number(input.value));
  const outputFrame = () => {
    const w = image?.naturalWidth ?? 1;
    const h = image?.naturalHeight ?? 1;
    return (
      crop ?? {
        x: 0,
        y: 0,
        width: w,
        height: h,
      }
    );
  };
  function setSize(bounds: CropBounds) {
    width.value = String(Math.min(8192, Math.max(1, Math.round(bounds.width))));
    height.value = String(
      Math.min(8192, Math.max(1, Math.round(bounds.height))),
    );
    aspect = dimension(width) / dimension(height);
  }
  function refresh() {
    const active = Boolean(image) && !busy;
    for (const button of [auto, manual, reset, download])
      button.disabled = !active;
    for (const input of [width, height, filename, format])
      input.disabled = busy || !image;
    fit.disabled = busy;
    alpha.disabled = busy || "jpg" === format.value;
    dpi.disabled = !active || "svg" === format.value || "webp" === format.value;
    lock.disabled = !active;
    auto.setAttribute("aria-pressed", String("auto" === mode));
    manual.setAttribute("aria-pressed", String("manual" === mode));
    alpha.setAttribute(
      "aria-pressed",
      String(transparent && "jpg" !== format.value),
    );
    lock.setAttribute("aria-pressed", String(aspectLocked));
    const validSize = width.validity.valid && height.validity.valid;
    download.disabled =
      !active || !validSize || (!dpi.disabled && !dpi.validity.valid);
    size.textContent =
      image && validSize ? `${dimension(width)} × ${dimension(height)} px` : "";
    picture.hidden = !image;
    picture.dataset.opaque = String(!transparent || "jpg" === format.value);
    frameElement.hidden = !image || !crop;
    if (!image) return;
    const scale = Math.min(
      preview.clientWidth / image.naturalWidth,
      preview.clientHeight / image.naturalHeight,
    );
    picture.style.width = `${image.naturalWidth * scale}px`;
    picture.style.height = `${image.naturalHeight * scale}px`;
    const bounds = outputFrame();
    frameElement.style.left = `${(100 * bounds.x) / image.naturalWidth}%`;
    frameElement.style.top = `${(100 * bounds.y) / image.naturalHeight}%`;
    frameElement.style.width = `${(100 * bounds.width) / image.naturalWidth}%`;
    frameElement.style.height = `${(100 * bounds.height) / image.naturalHeight}%`;
  }
  async function autoCrop() {
    if (!image) return;
    crop = await contentBounds(image.src, {
      padding: 8,
    });
    mode = crop ? "auto" : "none";
    if (crop) setSize(crop);
    else status.textContent = "No visible pixels to crop";
  }
  async function run(task: () => void | Promise<void>, message: string) {
    if (busy) return;
    busy = true;
    failure.replaceChildren();
    status.textContent = message;
    refresh();
    try {
      await task();
      if (status.textContent === message) status.textContent = "";
    } catch (error) {
      status.textContent = "";
      if (!(error instanceof DOMException && error.name === "AbortError"))
        failure.replaceChildren(
          createNativeErrorBar({
            sentence: "Could not export the drawing.",
            detail: error instanceof Error ? error.message : String(error),
          }),
        );
    } finally {
      busy = false;
      if (dialog.isConnected) refresh();
    }
  }
  function clearCrop() {
    if (!image) return;
    mode = "none";
    crop = null;
    status.textContent = "";
    setSize({
      x: 0,
      y: 0,
      width: image.naturalWidth,
      height: image.naturalHeight,
    });
    refresh();
  }
  async function capture() {
    const next = snapshot();
    if (!dialog.isConnected) return;
    const nextUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(next)}`;
    const decoded = await loadImage(nextUrl);
    if (!dialog.isConnected) return;
    image = decoded;
    source = next;
    displayImage.src = nextUrl;
    displayImage.hidden = false;
    mode = "none";
    crop = null;
    const w = decoded.naturalWidth;
    const h = decoded.naturalHeight;
    setSize({
      x: 0,
      y: 0,
      width: w,
      height: h,
    });
  }
  fit.onclick = () => void run(() => capture(), "Capturing…");
  auto.onclick = () => {
    if ("auto" === mode) clearCrop();
    else run(autoCrop, "Cropping…");
  };
  reset.onclick = clearCrop;
  manual.onclick = () => {
    if (!image) return;
    const w = image.naturalWidth;
    const h = image.naturalHeight;
    if ("manual" !== mode) {
      mode = "manual";
      crop = {
        ...inscribeAspect(
          0.8 * w,
          0.8 * h,
          dimension(width) / dimension(height),
        ),
      };
      crop.x += 0.1 * w;
      crop.y += 0.1 * h;
      setSize(crop);
    }
    refresh();
    frameElement.focus();
  };
  alpha.onclick = () => {
    transparent = !transparent;
    refresh();
  };
  lock.onclick = () => {
    aspect = dimension(width) / dimension(height);
    aspectLocked = !aspectLocked;
    refresh();
  };
  for (const [input, other] of [
    [width, height],
    [height, width],
  ]) {
    input.oninput = () => {
      if (aspectLocked && input.validity.valid) {
        const next = dimension(input) * (input === width ? 1 / aspect : aspect);
        other.value = String(Math.min(8192, Math.max(1, Math.round(next))));
      }
      refresh();
    };
  }
  dpi.oninput = () => refresh();
  format.onchange = () => {
    const stem = filename.value.replace(/\.[^./\\]+$/, "") || "image";
    filename.value = `${stem}.${format.value}`;
    refresh();
  };
  filename.oninput = () => {
    const matched = imageExportFormat(filename.value);
    if (matched) format.value = matched;
    refresh();
  };
  function pointerPoint(event: PointerEvent) {
    const box = picture.getBoundingClientRect();
    return {
      x: Math.min(
        image?.naturalWidth ?? 0,
        Math.max(
          0,
          ((event.clientX - box.left) / box.width) * (image?.naturalWidth ?? 0),
        ),
      ),
      y: Math.min(
        image?.naturalHeight ?? 0,
        Math.max(
          0,
          ((event.clientY - box.top) / box.height) *
            (image?.naturalHeight ?? 0),
        ),
      ),
    };
  }
  picture.onpointerdown = (event) => {
    if (!image || busy || 0 !== event.button || drag) return;
    event.preventDefault();
    const start = pointerPoint(event);
    const bounds = outputFrame();
    const move =
      !frameElement.hidden &&
      start.x >= bounds.x &&
      start.x <= bounds.x + bounds.width &&
      start.y >= bounds.y &&
      start.y <= bounds.y + bounds.height;
    drag = {
      id: event.pointerId,
      start,
      original: bounds,
      move,
      initialMode: mode,
      initialCrop: crop,
    };
    picture.setPointerCapture(event.pointerId);
  };
  picture.onpointermove = (event) => {
    if (!image || !drag || drag.id !== event.pointerId) return;
    const point = pointerPoint(event);
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;
    if (Math.hypot(dx, dy) < 1 && "manual" !== mode) return;
    const bounds = drag.original;
    mode = "manual";
    crop = drag.move
      ? {
          ...bounds,
          x: Math.min(
            image.naturalWidth - bounds.width,
            Math.max(0, bounds.x + dx),
          ),
          y: Math.min(
            image.naturalHeight - bounds.height,
            Math.max(0, bounds.y + dy),
          ),
        }
      : {
          x: Math.min(drag.start.x, point.x),
          y: Math.min(drag.start.y, point.y),
          width: Math.abs(dx),
          height: Math.abs(dy),
        };
    refresh();
  };
  function finishDrag(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return;
    if (
      "pointercancel" === event.type ||
      !crop ||
      crop.width < 1 ||
      crop.height < 1
    ) {
      mode = drag.initialMode;
      crop = drag.initialCrop;
    } else if (!drag.move) setSize(crop);
    drag = null;
    refresh();
  }
  picture.onpointerup = finishDrag;
  picture.onpointercancel = finishDrag;
  frameElement.onkeydown = (event) => {
    const deltas: Record<string, number[]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const delta = deltas[event.key];
    if (!image || !delta || busy) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const [dx, dy] = delta.map((d) => d * step);
    const bounds = outputFrame();
    if (event.altKey) {
      bounds.width = Math.min(
        image.naturalWidth - bounds.x,
        Math.max(1, bounds.width + dx),
      );
      bounds.height = Math.min(
        image.naturalHeight - bounds.y,
        Math.max(1, bounds.height + dy),
      );
      setSize(bounds);
    } else {
      bounds.x = Math.min(
        image.naturalWidth - bounds.width,
        Math.max(0, bounds.x + dx),
      );
      bounds.y = Math.min(
        image.naturalHeight - bounds.height,
        Math.max(0, bounds.y + dy),
      );
    }
    crop = bounds;
    mode = "manual";
    refresh();
  };
  function storeImage() {
    const snapshot = source;
    const decoded = image;
    if (!snapshot || !decoded || busy) return;
    const chosen = format.value as Format;
    const name = filename.value.trim();
    const stem = name.replace(/\.[^./\\]+$/, "") || "image";
    const named =
      imageExportFormat(name) === chosen ? name : `${stem}.${chosen}`;
    const bounds = outputFrame();
    const settings = {
      width: dimension(width),
      height: dimension(height),
      transparent,
      dpi: dimension(dpi),
    };
    const encode = (selectedName: string) => {
      const requested = imageExportFormat(selectedName);
      return encodeImageExport(snapshot, decoded, bounds, {
        ...settings,
        format: requested ?? chosen,
      });
    };
    void run(async () => {
      await save(await encode(named), named);
      status.textContent = "Image saved";
    }, "Saving…");
  }
  const layout = new ResizeObserver(refresh);
  dialog.addEventListener("toggle", (event) => {
    if (event instanceof CustomEvent && event.detail.newState === "closed")
      layout.disconnect();
  });
  dialog.show();
  layout.observe(preview);
  void run(async () => {
    await capture();
    await autoCrop();
  }, "Capturing…");
}
