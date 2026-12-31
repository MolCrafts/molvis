import type { Engine } from "@babylonjs/core";
import { productHeader } from "@molcrafts/molvis-core/native-chrome";
import { observeNativeTheme } from "@molcrafts/molvis-core/native-theme";
import type { ModeType, Molvis } from "@molcrafts/molvis-stage";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";

export const MOLVIS_VIEWER_CONTROLS = [
  "view",
  "trajectory",
  "mode",
  "info",
  "performance",
  "context-menu",
] as const;

export const MOLVIS_VIEWER_MODES = [
  "view",
  "select",
  "edit",
  "manipulate",
  "measure",
] as const;

/** Author-facing representation tokens. Complete visual presets, including the legacy flat look. */
export const MOLVIS_VIEWER_REPRESENTATIONS = [
  "ball-and-stick",
  "flat",
  "ball-and-tube",
  "tube",
  "metal-tube",
  "wireframe",
  "bubble",
  "spacefill",
  "skeletal",
  "graph",
] as const;

/**
 * Who owns the WebGL engine. `own` gives the viewer its own engine and
 * context; `shared` draws it through the page's one shared engine, without
 * panels, so a page of many viewers holds a single WebGL context.
 */
export const MOLVIS_VIEWER_ENGINES = ["own", "shared"] as const;

export type MolvisViewerControl = (typeof MOLVIS_VIEWER_CONTROLS)[number];
export type MolvisViewerEngine = (typeof MOLVIS_VIEWER_ENGINES)[number];
export type MolvisViewerMode = (typeof MOLVIS_VIEWER_MODES)[number];
export type MolvisViewerRepresentation =
  (typeof MOLVIS_VIEWER_REPRESENTATIONS)[number];

export interface MolvisViewerSource {
  label?: string;
  src?: string;
  content?: string;
  format?: string;
}

export interface MolvisViewerOptions extends MolvisViewerSource {
  controls: MolvisViewerControl[];
  modes: MolvisViewerMode[];
  mode: MolvisViewerMode;
  representation: MolvisViewerRepresentation;
  engine: MolvisViewerEngine;
  background?: string;
  width: string;
  height: string;
}

export interface MountedMolvisViewer {
  readonly app: Molvis;
  setLabel(label: string | null): void;
  start(): void;
  stop(): void;
  resize(): void;
  dispose(): void;
}

export interface MolvisStyleGalleryOptions extends MolvisViewerSource {
  representations: MolvisViewerRepresentation[];
  background?: string;
  rotationSpeed: number;
}

export interface MountedMolvisStyleGallery {
  readonly engine: Engine;
  readonly apps: readonly Molvis[];
  setLabel(label: string | null): void;
  start(): void;
  stop(): void;
  dispose(): void;
}

/** Read-only preview: no panels. Set `controls` to open a rail. */
const DEFAULT_CONTROLS: MolvisViewerControl[] = [];
const DEFAULT_MODES: MolvisViewerMode[] = ["view"];
const OBSERVED_ATTRIBUTES = [
  "src",
  "label",
  "format",
  "controls",
  "modes",
  "mode",
  "representation",
  "engine",
  "background",
  "width",
  "height",
] as const;

const GALLERY_OBSERVED_ATTRIBUTES = [
  "src",
  "label",
  "format",
  "representations",
  "background",
  "rotation-speed",
] as const;

function parseTokens<T extends string>(
  value: string | null,
  allowed: readonly T[],
  fallback: readonly T[],
  attribute: string,
): T[] {
  if (value === null || value.trim() === "") return [...fallback];
  const tokens = Array.from(new Set(value.trim().split(/\s+/)));
  const invalid = tokens.filter((token) => !allowed.includes(token as T));
  if (invalid.length > 0) {
    throw new Error(
      `Invalid ${attribute} value(s): ${invalid.join(", ")}. Expected: ${allowed.join(", ")}.`,
    );
  }
  return tokens as T[];
}

function directSourceTemplate(element: Element): HTMLTemplateElement | null {
  for (const child of element.children) {
    if (
      child instanceof HTMLTemplateElement &&
      child.hasAttribute("data-molvis-source")
    ) {
      return child;
    }
  }
  return null;
}

/**
 * Normalize inline molecular text from a `<template data-molvis-source>`.
 * Drops BOM and leading/trailing blank lines so XYZ `len()` (molrs ≤0.8.2)
 * never treats pretty-print indentation as a second frame header.
 */
export function normalizeInlineSource(text: string | null | undefined): string {
  if (!text) return "";
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  while (lines.length > 0 && lines[0].trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  return lines.join("\n");
}

/** Parse and validate the author-facing attributes and inline source. */
export function parseMolvisViewer(element: Element): MolvisViewerOptions {
  const src = element.getAttribute("src")?.trim() || undefined;
  const template = directSourceTemplate(element);
  const raw = template?.content.textContent ?? undefined;
  const content = raw === undefined ? undefined : normalizeInlineSource(raw);
  if (src && template) {
    throw new Error(
      "molvis-viewer accepts either src or inline source, not both.",
    );
  }
  if (!src && !template) {
    throw new Error(
      "molvis-viewer requires src or a <template data-molvis-source> child.",
    );
  }

  const format = element.getAttribute("format")?.trim() || undefined;
  if (template && !format) {
    throw new Error("Inline molvis-viewer source requires a format attribute.");
  }

  const controls = parseTokens(
    element.getAttribute("controls"),
    MOLVIS_VIEWER_CONTROLS,
    DEFAULT_CONTROLS,
    "controls",
  );
  const { modes, mode, engine } = parseViewerInteraction(element);
  return {
    src,
    label: element.getAttribute("label")?.trim() || undefined,
    content,
    format,
    controls: engine === "shared" ? [] : controls,
    modes,
    mode,
    representation: parseRepresentation(element.getAttribute("representation")),
    engine,
    background: element.getAttribute("background")?.trim() || undefined,
    width: element.getAttribute("width")?.trim() || "100%",
    height: element.getAttribute("height")?.trim() || "420px",
  };
}

function parseViewerInteraction(element: Element) {
  const modes = parseTokens(
    element.getAttribute("modes"),
    MOLVIS_VIEWER_MODES,
    DEFAULT_MODES,
    "modes",
  );
  if (!modes.includes("view")) {
    throw new Error('molvis-viewer modes must include "view".');
  }

  const mode = (element.getAttribute("mode")?.trim() ||
    "view") as MolvisViewerMode;
  if (!MOLVIS_VIEWER_MODES.includes(mode)) {
    throw new Error(`Invalid mode: ${mode}.`);
  }
  if (!modes.includes(mode)) {
    throw new Error(`Mode "${mode}" is not included in modes.`);
  }

  const engine = (element.getAttribute("engine")?.trim() ||
    "own") as MolvisViewerEngine;
  if (!MOLVIS_VIEWER_ENGINES.includes(engine)) {
    throw new Error(
      `Invalid engine: ${engine}. Expected: ${MOLVIS_VIEWER_ENGINES.join(", ")}.`,
    );
  }
  if (
    engine === "shared" &&
    (element.hasAttribute("controls") ||
      element.hasAttribute("modes") ||
      mode !== "view")
  ) {
    throw new Error(
      'A molvis-viewer with engine="shared" has no panels and only the view mode; drop controls, modes and mode.',
    );
  }

  return { modes, mode, engine };
}

function parseRepresentation(value: string | null): MolvisViewerRepresentation {
  const representation = (value?.trim() ||
    "ball-and-stick") as MolvisViewerRepresentation;
  if (!MOLVIS_VIEWER_REPRESENTATIONS.includes(representation)) {
    throw new Error(`Invalid representation: ${representation}.`);
  }
  return representation;
}

/** Parse a read-only, shared-engine rendering-style gallery declaration. */
export function parseMolvisStyleGallery(
  element: Element,
): MolvisStyleGalleryOptions {
  const src = element.getAttribute("src")?.trim() || undefined;
  const template = directSourceTemplate(element);
  const raw = template?.content.textContent ?? undefined;
  const content = raw === undefined ? undefined : normalizeInlineSource(raw);
  if (src && template) {
    throw new Error(
      "molvis-style-gallery accepts either src or inline source, not both.",
    );
  }
  if (!src && !template) {
    throw new Error(
      "molvis-style-gallery requires src or a <template data-molvis-source> child.",
    );
  }

  const format = element.getAttribute("format")?.trim() || undefined;
  if (template && !format) {
    throw new Error(
      "Inline molvis-style-gallery source requires a format attribute.",
    );
  }

  const rotationSpeedValue =
    element.getAttribute("rotation-speed")?.trim() || "0.08";
  const rotationSpeed = Number(rotationSpeedValue);
  if (!Number.isFinite(rotationSpeed) || rotationSpeed < 0) {
    throw new Error(
      `Invalid rotation-speed: ${rotationSpeedValue}. Expected a non-negative number.`,
    );
  }

  return {
    src,
    label: element.getAttribute("label")?.trim() || undefined,
    content,
    format,
    representations: parseTokens(
      element.getAttribute("representations"),
      MOLVIS_VIEWER_REPRESENTATIONS,
      MOLVIS_VIEWER_REPRESENTATIONS,
      "representations",
    ),
    background: element.getAttribute("background")?.trim() || undefined,
    rotationSpeed,
  };
}

/** Browser-native MolVis molecular viewer. Registration is explicit. */
export class MolvisViewerElement extends HTMLElement {
  static get observedAttributes(): readonly string[] {
    return OBSERVED_ATTRIBUTES;
  }

  private mounted: MountedMolvisViewer | null = null;
  private abortController: AbortController | null = null;
  private visibilityObserver: IntersectionObserver | null = null;
  private generation = 0;
  private readonly header = productHeader();
  private releaseTheme?: () => void;

  get app(): Molvis | null {
    return this.mounted?.app ?? null;
  }

  connectedCallback(): void {
    this.prepend(this.header);
    this.releaseTheme = observeNativeTheme(this);
    void this.reload();
  }

  disconnectedCallback(): void {
    this.releaseTheme?.();
    this.teardown();
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ): void {
    if (oldValue === newValue || !this.isConnected) return;
    if (name === "label") {
      this.mounted?.setLabel(newValue);
      return;
    }
    if (name === "width" || name === "height") {
      this.applyDimensions();
      this.mounted?.resize();
      return;
    }
    if (
      this.mounted &&
      (name === "mode" || name === "representation" || name === "background")
    ) {
      void this.applyLiveAttribute(this.mounted, name, newValue);
      return;
    }
    void this.reload();
  }

  private async applyLiveAttribute(
    mounted: MountedMolvisViewer,
    name: "mode" | "representation" | "background",
    value: string | null,
  ): Promise<void> {
    // A later preset supersedes this one. Mode and color changes are independent.
    const generation =
      name === "representation" ? ++this.generation : this.generation;
    try {
      if (name === "mode") {
        const { mode } = parseViewerInteraction(this);
        if (
          mounted.app.modeManager?.isModeEnabled(mode as ModeType) === false
        ) {
          throw new Error(`Mode "${mode}" is disabled by the mounted app.`);
        }
        mounted.app.setMode(mode);
      } else if (name === "representation") {
        await mounted.app.applyVisualPreset(parseRepresentation(value));
      } else {
        const color = value?.trim();
        if (color) mounted.app.setBackgroundColor(color);
        else void this.reload();
      }
    } catch (error) {
      if (
        generation !== this.generation ||
        mounted !== this.mounted ||
        !this.isConnected
      )
        return;
      this.showError(error, name);
    }
  }

  async reload(): Promise<void> {
    const generation = ++this.generation;
    this.teardownMounted();
    this.applyDimensions();

    let options: MolvisViewerOptions;
    try {
      options = parseMolvisViewer(this);
    } catch (error) {
      this.showError(error);
      return;
    }

    const root = this.ownerDocument.createElement("div");
    root.dataset.molvisViewerRoot = "";
    root.style.cssText =
      "position:relative;width:100%;height:calc(100% - 40px);overflow:hidden;";
    this.appendChild(root);
    this.dataset.state = "loading";

    const abortController = new AbortController();
    this.abortController = abortController;
    try {
      const { mountMolvisViewer } = await import("./web_component_runtime");
      if (generation !== this.generation || !this.isConnected) return;
      const mounted = await mountMolvisViewer(
        root,
        options,
        abortController.signal,
      );
      if (generation !== this.generation || !this.isConnected) {
        mounted.dispose();
        return;
      }
      this.mounted = mounted;
      // The label may have changed while the source was loading.
      const label = this.getAttribute("label");
      if ((label?.trim() || undefined) !== options.label)
        mounted.setLabel(label);
      this.observeMountedViewer();
      this.dataset.state = "ready";
      this.dispatchEvent(
        new CustomEvent("molvis:ready", {
          detail: { app: mounted.app },
          bubbles: true,
          composed: true,
        }),
      );
    } catch (error) {
      if (generation !== this.generation || abortController.signal.aborted) {
        return;
      }
      this.showError(error);
    }
  }

  private applyDimensions(): void {
    const width = this.getAttribute("width")?.trim();
    const height = this.getAttribute("height")?.trim();
    this.style.width = width || "";
    this.style.height = height || "";
  }

  private observeMountedViewer(): void {
    if (!this.mounted) return;
    // Resize is owned by Molvis. Host only pauses when offscreen.
    this.visibilityObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) this.mounted?.start();
        else this.mounted?.stop();
      }
    });
    this.visibilityObserver.observe(this);
  }

  private showError(value: unknown, attribute?: string): void {
    this.teardownMounted();
    const error = value instanceof Error ? value : new Error(String(value));
    const message = createNativeErrorBar({
      sentence: "Could not display the structure.",
      detail: error.message,
    });
    message.dataset.molvisViewerError = "";
    this.appendChild(message);
    this.dataset.state = "error";
    this.dispatchEvent(
      new CustomEvent("molvis:error", {
        detail: attribute ? { error, attribute } : { error },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private teardownMounted(): void {
    this.abortController?.abort();
    this.abortController = null;
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = null;
    this.mounted?.dispose();
    this.mounted = null;
    for (const child of Array.from(this.children)) {
      if (child.hasAttribute("data-molvis-viewer-root")) child.remove();
      if (child.hasAttribute("data-molvis-viewer-error")) child.remove();
    }
  }

  private teardown(): void {
    ++this.generation;
    this.teardownMounted();
    delete this.dataset.state;
  }
}

/** Read-only multi-canvas gallery backed by one BabylonJS engine. */
export class MolvisStyleGalleryElement extends HTMLElement {
  static get observedAttributes(): readonly string[] {
    return GALLERY_OBSERVED_ATTRIBUTES;
  }

  private mounted: MountedMolvisStyleGallery | null = null;
  private abortController: AbortController | null = null;
  private visibilityObserver: IntersectionObserver | null = null;
  private generation = 0;
  private readonly header = productHeader();
  private releaseTheme?: () => void;

  get engine(): Engine | null {
    return this.mounted?.engine ?? null;
  }

  get apps(): readonly Molvis[] {
    return this.mounted?.apps ?? [];
  }

  connectedCallback(): void {
    this.prepend(this.header);
    this.releaseTheme = observeNativeTheme(this);
    void this.reload();
  }

  disconnectedCallback(): void {
    this.releaseTheme?.();
    this.teardown();
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ): void {
    if (oldValue === newValue || !this.isConnected) return;
    if (name === "label") {
      this.mounted?.setLabel(newValue);
      return;
    }
    void this.reload();
  }

  async reload(): Promise<void> {
    const generation = ++this.generation;
    this.teardownMounted();

    let options: MolvisStyleGalleryOptions;
    try {
      options = parseMolvisStyleGallery(this);
    } catch (error) {
      this.showError(error);
      return;
    }

    const root = document.createElement("div");
    root.dataset.molvisStyleGalleryRoot = "";
    root.className = "molvis-style-gallery__grid";
    this.appendChild(root);
    this.dataset.state = "loading";

    const abortController = new AbortController();
    this.abortController = abortController;
    try {
      const { mountMolvisStyleGallery } = await import(
        "./web_component_runtime"
      );
      if (generation !== this.generation || !this.isConnected) return;
      const mounted = await mountMolvisStyleGallery(
        root,
        options,
        abortController.signal,
      );
      if (generation !== this.generation || !this.isConnected) {
        mounted.dispose();
        return;
      }
      this.mounted = mounted;
      // The label may have changed while the source was loading.
      const label = this.getAttribute("label");
      if ((label?.trim() || undefined) !== options.label)
        mounted.setLabel(label);
      this.visibilityObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) mounted.start();
          else mounted.stop();
        }
      });
      this.visibilityObserver.observe(this);
      this.dataset.state = "ready";
      this.dispatchEvent(
        new CustomEvent("molvis:ready", {
          detail: { engine: mounted.engine, apps: mounted.apps },
          bubbles: true,
          composed: true,
        }),
      );
    } catch (error) {
      if (generation !== this.generation || abortController.signal.aborted) {
        return;
      }
      this.showError(error);
    }
  }

  private showError(value: unknown): void {
    this.teardownMounted();
    const error = value instanceof Error ? value : new Error(String(value));
    const message = createNativeErrorBar({
      sentence: "Could not display the style gallery.",
      detail: error.message,
    });
    message.dataset.molvisStyleGalleryError = "";
    this.appendChild(message);
    this.dataset.state = "error";
    this.dispatchEvent(
      new CustomEvent("molvis:error", {
        detail: { error },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private teardownMounted(): void {
    this.abortController?.abort();
    this.abortController = null;
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = null;
    this.mounted?.dispose();
    this.mounted = null;
    for (const child of Array.from(this.children)) {
      if (child.hasAttribute("data-molvis-style-gallery-root")) child.remove();
      if (child.hasAttribute("data-molvis-style-gallery-error")) child.remove();
    }
  }

  private teardown(): void {
    ++this.generation;
    this.teardownMounted();
    delete this.dataset.state;
  }
}

function ensureDefaultStyle(tag: string, declaration: string): void {
  const id = `molvis-viewer-style-${tag}`;
  if (document.getElementById(id)) return;
  const style = document.createElement("style");
  style.id = id;
  style.textContent = `:where(${tag}){${declaration}}`;
  document.head.appendChild(style);
}

/** Define the viewer once without making the main package import side-effecting. */
export function defineMolvisViewer(tag = "molvis-viewer"): void {
  if (!customElements.get(tag)) customElements.define(tag, MolvisViewerElement);
  ensureDefaultStyle(
    tag,
    "display:block;position:relative;width:100%;height:420px;overflow:hidden;",
  );
}

/** Define the style gallery once without making the main package side-effecting. */
export function defineMolvisStyleGallery(tag = "molvis-style-gallery"): void {
  if (!customElements.get(tag)) {
    customElements.define(tag, MolvisStyleGalleryElement);
  }
  ensureDefaultStyle(
    tag,
    "display:block;width:100%;min-height:12rem;overflow:visible;",
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "molvis-viewer": MolvisViewerElement;
    "molvis-style-gallery": MolvisStyleGalleryElement;
  }
}
