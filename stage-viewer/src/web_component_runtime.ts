import { Engine } from "@babylonjs/core";
import {
  findVisualPreset,
  ModeType,
  Molvis,
  type MolvisConfig,
} from "@molcrafts/molvis-stage";
import {
  describeFormat,
  FILE_FORMAT_REGISTRY,
  type FileFormat,
  inferFormatFromFilename,
  loadFileContent,
} from "@molcrafts/molvis-stage/io";
import type {
  MolvisStyleGalleryOptions,
  MolvisViewerOptions,
  MountedMolvisStyleGallery,
  MountedMolvisViewer,
} from "./element";
import {
  advanceGalleryCameraRotation,
  GALLERY_CAMERA_Z_OFFSET,
} from "./gallery_camera";
import { SharedViewerEngine } from "./shared_engine";

export { advanceGalleryCameraRotation } from "./gallery_camera";

function resolveFormat(
  value: string | undefined,
  filename: string,
): FileFormat {
  const candidate = value || inferFormatFromFilename(filename);
  if (!candidate) {
    throw new Error(
      `Unable to infer a molecular format from "${filename}"; add format explicitly.`,
    );
  }
  if (!FILE_FORMAT_REGISTRY.some((item) => item.format === candidate)) {
    throw new Error(`Unsupported molecular format: ${candidate}.`);
  }
  return candidate as FileFormat;
}

/** Use only a decoded remote filename, never the loader's synthetic inline name. */
export function canvasLabel(
  label: string | null | undefined,
  filename = "",
  style?: string,
): string {
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const name = label?.trim() || stem.trim() || "Molecular structure";
  return style ? `${name} rendered as ${style}` : name;
}

function bindCanvasLabel(
  canvas: HTMLCanvasElement,
  label: string | undefined,
  filename?: string,
  style?: string,
): MountedMolvisViewer["setLabel"] {
  const setLabel = (value: string | null) => {
    canvas.setAttribute("aria-label", canvasLabel(value, filename, style));
  };
  setLabel(label ?? null);
  return setLabel;
}

interface ResolvedSource {
  content: string | Uint8Array;
  filename: string;
  format: FileFormat;
}

async function resolveSource(
  options: Pick<MolvisViewerOptions, "src" | "content" | "format">,
  signal: AbortSignal,
  baseURI = document.baseURI,
): Promise<ResolvedSource> {
  if (options.src) {
    const url = new URL(options.src, baseURI);
    const filename =
      decodeURIComponent(url.pathname.split("/").pop() || "") ||
      "remote-structure";
    const format = resolveFormat(options.format, filename);
    const response = await fetch(url, { signal });
    if (!response.ok) {
      throw new Error(
        `Failed to load ${options.src}: HTTP ${response.status} ${response.statusText}.`,
      );
    }
    const descriptor = describeFormat(format);
    const content =
      descriptor.payload === "binary"
        ? new Uint8Array(await response.arrayBuffer())
        : await response.text();
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    return { content, filename, format };
  }

  const format = resolveFormat(options.format, `inline.${options.format}`);
  return {
    content: options.content ?? "",
    filename: `inline.${describeFormat(format).extensions[0]}`,
    format,
  };
}

async function loadResolvedSource(
  app: Molvis,
  source: ResolvedSource,
): Promise<void> {
  const content =
    typeof source.content === "string"
      ? source.content
      : new Uint8Array(source.content);
  await loadFileContent(app, content, source.filename, source.format);
}

/** Heavy runtime loaded only after a MolVis Web Component connects. */
export async function mountMolvisViewer(
  root: HTMLElement,
  options: MolvisViewerOptions,
  signal: AbortSignal,
): Promise<MountedMolvisViewer> {
  if (options.engine === "shared") {
    return mountSharedMolvisViewer(root, options, signal);
  }
  const controls = new Set(options.controls);
  const config: MolvisConfig = {
    showUI: true,
    enabledModes: options.modes as ModeType[],
    ui: {
      showViewPanel: controls.has("view"),
      showTrajPanel: controls.has("trajectory"),
      showModePanel: controls.has("mode"),
      showInfoPanel: controls.has("info"),
      showPerfPanel: controls.has("performance"),
      showContextMenu: controls.has("context-menu"),
    },
  };
  const app = new Molvis(root, config, { grid: { enabled: false } });
  let setLabel: MountedMolvisViewer["setLabel"];
  try {
    const source = await resolveSource(
      options,
      signal,
      root.ownerDocument.baseURI,
    );
    setLabel = bindCanvasLabel(
      app.canvas,
      options.label,
      options.src && source.filename,
    );
    await loadResolvedSource(app, source);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    await app.applyVisualPreset(options.representation);
    if (options.background) app.setBackgroundColor(options.background);
    await app.start();
    app.setMode(options.mode);
  } catch (error) {
    app.destroy();
    throw error;
  }

  let disposed = false;
  return {
    app,
    setLabel,
    start: () => {
      if (!disposed) void app.start();
    },
    stop: () => {
      if (!disposed) app.stop();
    },
    resize: () => {
      if (!disposed) app.resize();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      app.destroy();
    },
  };
}

/**
 * Mount one viewer on the page's shared engine: a GUI-less, interactive
 * MolVis scene drawn onto its own 2D canvas through an engine view. The
 * viewer is drawn only while on screen and after a change; see
 * {@link SharedViewerEngine}.
 */
async function mountSharedMolvisViewer(
  root: HTMLElement,
  options: MolvisViewerOptions,
  signal: AbortSignal,
): Promise<MountedMolvisViewer> {
  const source = await resolveSource(
    options,
    signal,
    root.ownerDocument.baseURI,
  );
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");

  const canvas = root.ownerDocument.createElement("canvas");
  canvas.setAttribute("role", "img");
  const setLabel = bindCanvasLabel(
    canvas,
    options.label,
    options.src && source.filename,
  );
  canvas.style.cssText =
    "display:block;width:100%;height:100%;touch-action:none;";
  root.appendChild(canvas);

  const shared = SharedViewerEngine.acquire();
  const app = new Molvis(
    canvas,
    {
      gui: false,
      engine: shared.engine,
      enabledModes: [ModeType.View],
      engineOwnership: "external",
      interactive: true,
      decorations: false,
      canvas: { preserveDrawingBuffer: false },
    },
    { grid: { enabled: false } },
  );
  shared.add(canvas, app);
  const { ResizeObserver } = root.ownerDocument.defaultView ?? window;
  const resizeObserver = new ResizeObserver(() => shared.invalidate(canvas));
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    resizeObserver.disconnect();
    shared.remove(canvas);
    app.destroy();
  };
  try {
    await loadResolvedSource(app, source);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    await app.applyVisualPreset(options.representation);
    if (options.background) app.setBackgroundColor(options.background);
    app.world.fit({ viewDirection: "iso" });
  } catch (error) {
    dispose();
    throw error;
  }
  resizeObserver.observe(canvas);
  shared.invalidate(canvas);

  return {
    app,
    setLabel,
    start: () => {
      if (!disposed) shared.setVisible(canvas, true);
    },
    stop: () => {
      if (!disposed) shared.setVisible(canvas, false);
    },
    resize: () => {
      if (!disposed) shared.invalidate(canvas);
    },
    dispose,
  };
}

/**
 * Mount several independent MolVis scenes onto BabylonJS engine views.
 * The visible canvases are 2D copy targets; one hidden WebGL canvas owns the
 * only engine/context, so the gallery stays comfortably below browser context
 * limits even when every representation is shown.
 */
export async function mountMolvisStyleGallery(
  root: HTMLElement,
  options: MolvisStyleGalleryOptions,
  signal: AbortSignal,
): Promise<MountedMolvisStyleGallery> {
  const source = await resolveSource(
    options,
    signal,
    root.ownerDocument.baseURI,
  );
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");

  const { ownerDocument: document } = root;
  const { IntersectionObserver } = document.defaultView ?? window;
  const masterCanvas = document.createElement("canvas");
  masterCanvas.dataset.molvisGalleryEngineCanvas = "";
  masterCanvas.width = 1;
  masterCanvas.height = 1;
  masterCanvas.setAttribute("aria-hidden", "true");
  masterCanvas.style.cssText =
    "position:fixed;left:-2px;top:-2px;width:1px;height:1px;opacity:0;pointer-events:none;";
  root.appendChild(masterCanvas);

  const engine = new Engine(
    masterCanvas,
    true,
    {
      alpha: false,
      preserveDrawingBuffer: false,
      stencil: true,
    },
    false,
  );
  const apps: Molvis[] = [];
  const labels: MountedMolvisViewer["setLabel"][] = [];
  const appByCanvas = new Map<HTMLCanvasElement, Molvis>();
  const views: Array<{ target: HTMLCanvasElement; enabled: boolean }> = [];
  let cardObserver: IntersectionObserver | null = null;
  let disposed = false;
  let running = false;
  const render = () => {
    const target = engine.activeView?.target;
    if (!target) return;
    const app = appByCanvas.get(target);
    if (!app) return;
    advanceGalleryCameraRotation(
      app.world.camera,
      engine.getDeltaTime(),
      options.rotationSpeed,
    );
    app.world.renderOnce();
  };

  const stop = () => {
    if (!running) return;
    running = false;
    engine.stopRenderLoop(render);
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stop();
    cardObserver?.disconnect();
    cardObserver = null;
    for (const canvas of appByCanvas.keys()) engine.unRegisterView(canvas);
    for (const app of apps) app.destroy();
    engine.dispose();
  };

  try {
    for (const representationId of options.representations) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const representation = findVisualPreset(representationId);
      const card = document.createElement("figure");
      card.className = "molvis-style-gallery__card";

      const preview = document.createElement("div");
      preview.className = "molvis-style-gallery__preview";
      preview.addEventListener("contextmenu", (event) =>
        event.preventDefault(),
      );
      const canvas = document.createElement("canvas");
      canvas.className = "molvis-style-gallery__canvas";
      canvas.setAttribute("role", "img");
      labels.push(
        bindCanvasLabel(
          canvas,
          options.label,
          options.src && source.filename,
          representation.name,
        ),
      );
      preview.appendChild(canvas);

      const caption = document.createElement("figcaption");
      caption.className = "molvis-style-gallery__caption";
      const name = document.createElement("strong");
      name.textContent = representation.name;
      const id = document.createElement("code");
      id.textContent = representation.id;
      caption.append(name, id);
      card.append(preview, caption);
      root.appendChild(card);

      const app = new Molvis(
        canvas,
        {
          gui: false,
          engine,
          engineOwnership: "external",
          interactive: false,
          decorations: false,
          canvas: { preserveDrawingBuffer: false },
        },
        { grid: { enabled: false } },
      );
      apps.push(app);
      appByCanvas.set(canvas, app);
      views.push(engine.registerView(canvas, app.world.camera, true));

      await loadResolvedSource(app, source);
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      await app.applyVisualPreset(representationId);
      if (options.background) app.setBackgroundColor(options.background);
      app.world.fit({ viewDirection: "iso" });
      // ArcRotateCamera.beta is the polar angle measured down from +Z, so
      // subtracting 30° raises the gallery view toward +Z. Keep this local to
      // the gallery; ordinary viewers retain MolVis's standard isometric pose.
      app.world.camera.beta = Math.max(
        0.01,
        app.world.camera.beta - GALLERY_CAMERA_Z_OFFSET,
      );
    }

    cardObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const canvas = entry.target.querySelector("canvas");
        const view = views.find((candidate) => candidate.target === canvas);
        if (view) view.enabled = entry.isIntersecting;
      }
    });
    for (const card of root.querySelectorAll(".molvis-style-gallery__card")) {
      cardObserver.observe(card);
    }
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    engine,
    apps,
    setLabel: (label) => {
      for (const setLabel of labels) setLabel(label);
    },
    start: () => {
      if (disposed || running) return;
      running = true;
      engine.runRenderLoop(render);
    },
    stop,
    dispose,
  };
}
