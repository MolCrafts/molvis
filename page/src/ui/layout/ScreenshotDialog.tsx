import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Input,
  makeStyles,
  mergeClasses,
  Select,
  shorthands,
  ToggleButton,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ArrowSyncRegular,
  CropRegular,
  DismissRegular,
  LinkDismissRegular,
  LinkRegular,
  SpinnerIosRegular,
} from "@fluentui/react-icons";
import { embedDpi } from "@molcrafts/molvis-core/image-crop";
import {
  type CropBounds,
  cropToRect,
  findAlphaBounds,
  type Molvis,
  reencodeImage,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import { useViewerOperation } from "@/hooks/useViewerOperation";
import { OPAQUE_WHITE } from "@/ui/layout/scene-backgrounds";

const useStyles = makeStyles({
  transparencyGrid: {
    backgroundImage: `repeating-conic-gradient(${tokens.colorNeutralBackground4} 0% 25%, ${tokens.colorNeutralBackground1} 0% 50%)`,
    backgroundSize: "16px 16px",
  },
  dialogSurface: {
    display: "flex",
    height: "fit-content",
    maxHeight: "calc(100vh - 2rem)",
    width: "min(90vw, 71.25rem, calc((100vh - 2rem) * 4 / 3))",
    maxWidth: "none",
    flexDirection: "column",
    gap: 0,
    overflow: "hidden",
    padding: tokens.spacingHorizontalL,
    "@media (min-width: 640px)": { maxWidth: "none" },
  },
  fieldset: {
    display: "flex",
    minHeight: "0px",
    minWidth: "0px",
    flex: "1",
    gap: 0,
    "@media (max-width: 640px)": { flexDirection: "column" },
  },
  row: {
    position: "relative",
    display: "flex",
    minWidth: "0px",
    flex: "1",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    padding: tokens.spacingHorizontalL,
  },
  surface: { backgroundColor: tokens.colorNeutralForegroundStaticInverted },
  column: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground1,
  },
  loader2: {
    height: "24px",
    width: "24px",
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  content: {
    position: "relative",
    WebkitUserSelect: "none",
    userSelect: "none",
  },
  img: { display: "block", width: "100%", height: "100%", cursor: "crosshair" },
  overlay: {
    pointerEvents: "none",
    position: "absolute",
    inset: "0px",
    backgroundColor: tokens.colorBackgroundOverlay,
  },
  button: {
    position: "absolute",
    height: "auto",
    cursor: "move",
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    ...shorthands.borderColor(tokens.colorBrandForeground1),
    backgroundColor: "transparent",
    padding: 0,
    fontWeight: tokens.fontWeightRegular,
    ":hover": { backgroundColor: "transparent" },
  },
  row2: {
    position: "absolute",
    inset: "0px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.colorBackgroundOverlay,
  },
  loader22: {
    height: "24px",
    width: "24px",
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    color: tokens.colorNeutralForegroundStaticInverted,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground1,
  },
  overlay2: {
    position: "absolute",
    bottom: "12px",
    left: "12px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorBackgroundOverlay,
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXS,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    letterSpacing: "0.03em",
    color: tokens.colorNeutralForegroundStaticInverted,
  },
  button2: { position: "absolute", right: "12px", bottom: "12px" },
  scrollArea: {
    width: "17.5rem",
    flexShrink: "0",
    overflowY: "auto",
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    "@media (max-width: 640px)": { width: "100%", borderLeftWidth: 0 },
  },
  row3: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  content2: {
    minWidth: "0px",
    flex: "1",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  text2: {
    width: "40px",
    flexShrink: "0",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  input: {
    height: "24px",
    flex: "1",
    minWidth: "0px",
  },
  text3: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  column2: {
    display: "flex",
    flexShrink: "0",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingHorizontalXS,
    alignSelf: "stretch",
  },
  text4: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
  },
  button3: { width: "100%" },
  loader23: {
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  row4: { display: "flex", gap: tokens.spacingHorizontalS },
  button4: { minWidth: "0px", flex: "1" },
  input2: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontFamily: tokens.fontFamilyMonospace,
    flex: "1",
    minWidth: "0px",
  },
  content3: { padding: tokens.spacingHorizontalS },
  content4: {
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    "&:last-child": { borderBottomStyle: "solid", borderBottomWidth: "0px" },
  },
  label2: {
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    letterSpacing: "0.03em",
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
  },
  content5: {
    paddingInline: tokens.spacingHorizontalS,
    paddingBottom: tokens.spacingVerticalS,
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
});

type CropMode = "none" | "auto" | "manual";
type SaveFormat = "png" | "jpg" | "webp";

const FORMAT_TO_EXT: Record<SaveFormat, string> = {
  png: "png",
  jpg: "jpg",
  webp: "webp",
};

const FORMAT_TO_MIME: Record<SaveFormat, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

const formatFromExt = (ext: string): SaveFormat | null => {
  const e = ext.toLowerCase();
  if (e === "png") return "png";
  if (e === "jpg" || e === "jpeg") return "jpg";
  if (e === "webp") return "webp";
  return null;
};

const swapExtension = (name: string, newExt: string): string => {
  const m = name.match(/^(.*?)(\.[^./\\]+)?$/);
  const stem = m?.[1] ?? name;
  return `${stem || "molvis-screenshot"}.${newExt}`;
};

interface ScreenshotDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  app: Molvis | null;
}

const MIN_DIM = 16;
// Captures render in tiles, so the GPU texture limit does not cap them.
const MAX_DIM = 16384;
const AUTO_CROP_PADDING = 8;
/** Default output aspect ratio (width / height). */
const DEFAULT_ASPECT = 4 / 3;

const gcd = (a: number, b: number): number => {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
};

/** Compact aspect label, preferring common standards (4:3, 16:9, …). */
const formatAspectLabel = (w: number, h: number): string => {
  if (!(w > 0) || !(h > 0)) return "–";
  const r = w / h;
  const standards: [number, string][] = [
    [4 / 3, "4:3"],
    [3 / 4, "3:4"],
    [16 / 9, "16:9"],
    [9 / 16, "9:16"],
    [1, "1:1"],
    [3 / 2, "3:2"],
    [2 / 3, "2:3"],
    [21 / 9, "21:9"],
  ];
  for (const [ar, label] of standards) {
    if (Math.abs(r - ar) < 0.012) return label;
  }
  const g = gcd(w, h);
  const rw = Math.round(w / g);
  const rh = Math.round(h / g);
  if (rw > 100 || rh > 100) return r.toFixed(2);
  return `${rw}:${rh}`;
};
const CAPTURE_COPY = {
  running: "Capturing…",
  success: "",
  error: "Could not capture the viewport",
};
const AUTO_CROP_COPY = {
  running: "Cropping…",
  success: "",
  error: "Could not auto-crop the preview",
};
const SAVE_COPY = {
  running: "Encoding and saving the image…",
  success: "Screenshot saved",
  error: "Could not save the screenshot",
};

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const resp = await fetch(dataUrl);
  return await resp.blob();
}

const mimeForExt = (ext: string): string => {
  const e = ext.toLowerCase();
  if (e === "jpg" || e === "jpeg") return "image/jpeg";
  if (e === "webp") return "image/webp";
  return "image/png";
};

const clampDim = (n: number): number =>
  Math.max(MIN_DIM, Math.min(MAX_DIM, Math.round(n)));

async function computeAutoBounds(
  dataUrl: string,
  padding: number,
): Promise<CropBounds | null> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        reject(new Error("Failed to acquire 2D context"));
        return;
      }
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const raw = findAlphaBounds(data.data, canvas.width, canvas.height);
      if (!raw) {
        resolve(null);
        return;
      }
      const x = Math.max(0, raw.x - padding);
      const y = Math.max(0, raw.y - padding);
      const right = Math.min(canvas.width, raw.x + raw.width + padding);
      const bottom = Math.min(canvas.height, raw.y + raw.height + padding);
      resolve({ x, y, width: right - x, height: bottom - y });
    };
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = dataUrl;
  });
}

function inscribeAspect(
  viewW: number,
  viewH: number,
  targetAspect: number,
): CropBounds {
  if (!(targetAspect > 0) || !Number.isFinite(targetAspect)) {
    return { x: 0, y: 0, width: viewW, height: viewH };
  }
  const viewAspect = viewW / viewH;
  if (targetAspect >= viewAspect) {
    const w = viewW;
    const h = w / targetAspect;
    return { x: 0, y: (viewH - h) / 2, width: w, height: h };
  }
  const h = viewH;
  const w = h * targetAspect;
  return { x: (viewW - w) / 2, y: 0, width: w, height: h };
}

async function resampleToSize(
  dataUrl: string,
  targetW: number,
  targetH: number,
  mime: string,
  quality: number,
  opts?: { flattenWhite?: boolean },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Failed to acquire 2D context"));
        return;
      }
      if (opts?.flattenWhite) {
        ctx.fillStyle = OPAQUE_WHITE;
        ctx.fillRect(0, 0, targetW, targetH);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, targetW, targetH);
      resolve(canvas.toDataURL(mime, quality));
    };
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = dataUrl;
  });
}

/** Composite alpha onto white (opaque output / JPEG). */
async function flattenOnWhite(
  dataUrl: string,
  mime: string,
  quality: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Failed to acquire 2D context"));
        return;
      }
      ctx.fillStyle = OPAQUE_WHITE;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      resolve(canvas.toDataURL(mime, quality));
    };
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = dataUrl;
  });
}

export const ScreenshotDialog: React.FC<ScreenshotDialogProps> = ({
  app,
  open,
  onOpenChange: setOpen,
}) => {
  const styles = useStyles();

  const [widthStr, setWidthStr] = useState("1600");
  const [heightStr, setHeightStr] = useState("1200");
  const [dpiStr, setDpiStr] = useState("96");
  const [transparent, setTransparent] = useState(true);
  const [aspectLocked, setAspectLocked] = useState(true);
  const [lockedAspect, setLockedAspect] = useState(DEFAULT_ASPECT);

  const [format, setFormat] = useState<SaveFormat>("png");
  const [filename, setFilename] = useState("molvis-screenshot.png");

  const [cropMode, setCropMode] = useState<CropMode>("none");
  const [manualCrop, setManualCrop] = useState<CropBounds | null>(null);
  const [autoBounds, setAutoBounds] = useState<CropBounds | null>(null);

  const [rawUrl, setRawUrl] = useState<string | null>(null);
  const [rawSize, setRawSize] = useState<{ w: number; h: number } | null>(null);

  const captureOperation = useViewerOperation();
  const cropOperation = useViewerOperation();
  const saveOperation = useViewerOperation();
  const capturing = captureOperation.running;
  // Auto-crop is local to the preview bitmap — keep the form interactive.
  const busy = captureOperation.running || saveOperation.running;
  const operationFeedback =
    saveOperation.feedback ??
    cropOperation.feedback ??
    captureOperation.feedback;

  const imgRef = useRef<HTMLImageElement | null>(null);
  type DragState =
    | {
        mode: "create";
        startPctX: number;
        startPctY: number;
        rectLeft: number;
        rectTop: number;
        rectW: number;
        rectH: number;
      }
    | {
        mode: "move";
        startPctX: number;
        startPctY: number;
        rectLeft: number;
        rectTop: number;
        rectW: number;
        rectH: number;
        baseFrame: CropBounds;
      };
  const dragStateRef = useRef<DragState | null>(null);
  type DraftRectPct = { x: number; y: number; w: number; h: number };
  const [draftRect, setDraftRect] = useState<DraftRectPct | null>(null);

  const widthNum = Number.parseInt(widthStr, 10) || 0;
  const heightNum = Number.parseInt(heightStr, 10) || 0;
  const dpiNum = Number.parseInt(dpiStr, 10) || 96;
  const targetAspect = heightNum > 0 ? widthNum / heightNum : 0;

  // Always capture with alpha; Transparent is applied at preview/export only
  // so option toggles never re-shot the viewport.
  const captureViewport = useCallback(async () => {
    if (!app) return;
    cropOperation.reset();
    saveOperation.reset();
    const canvas = app.canvas;
    const w = canvas.width;
    const h = canvas.height;
    await captureOperation.run(
      async () => {
        const raw = await app.screenshot({
          width: w,
          height: h,
          transparentBackground: true,
          format: "png",
          autoCrop: false,
        });
        setRawUrl(raw);
        setRawSize({ w, h });
        setManualCrop(null);
        setDraftRect(null);
        setAutoBounds(null);
        setCropMode("none");
      },
      CAPTURE_COPY,
      { feedbackMode: "errors" },
    );
  }, [app, captureOperation.run, cropOperation.reset, saveOperation.reset]);

  const captureRef = useRef(captureViewport);
  captureRef.current = captureViewport;

  const syncOutputSize = useCallback(
    (w: number, h: number, opts?: { adoptAspect?: boolean }) => {
      const cw = clampDim(w);
      const ch = clampDim(h);
      setWidthStr(String(cw));
      setHeightStr(String(ch));
      if (opts?.adoptAspect !== false && cw > 0 && ch > 0) {
        setLockedAspect(cw / ch);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open || !app) return;
    const canvas = app.canvas;
    // Default 4:3 output inscribed in the live viewport (native px).
    const frame = inscribeAspect(canvas.width, canvas.height, DEFAULT_ASPECT);
    setWidthStr(String(Math.round(frame.width)));
    setHeightStr(String(Math.round(frame.height)));
    setAspectLocked(true);
    setLockedAspect(DEFAULT_ASPECT);
    setDpiStr("96");
    setTransparent(true);
    setCropMode("none");
    setManualCrop(null);
    setDraftRect(null);
    setAutoBounds(null);
    setRawUrl(null);
    setFormat("png");
    setFilename("molvis-screenshot.png");
    captureOperation.reset();
    cropOperation.reset();
    saveOperation.reset();
    void captureRef.current();
  }, [
    open,
    app,
    captureOperation.reset,
    cropOperation.reset,
    saveOperation.reset,
  ]);

  const onFormatChange = (value: string) => {
    const next = value as SaveFormat;
    setFormat(next);
    setFilename((current) => swapExtension(current, FORMAT_TO_EXT[next]));
    saveOperation.reset();
  };

  const onFilenameChange = (value: string) => {
    setFilename(value);
    saveOperation.reset();
    const ext = value.match(/\.([a-z0-9]+)$/i)?.[1];
    if (!ext) return;
    const matched = formatFromExt(ext);
    if (matched && matched !== format) setFormat(matched);
  };

  useEffect(() => {
    if (cropMode !== "auto" || !rawUrl) {
      setAutoBounds(null);
      cropOperation.reset();
      return;
    }
    let cancelled = false;
    saveOperation.reset();
    void cropOperation.run(
      async () => {
        const bounds = await computeAutoBounds(rawUrl, AUTO_CROP_PADDING);
        if (cancelled) {
          throw new DOMException("Auto-crop cancelled", "AbortError");
        }
        setAutoBounds(bounds);
        if (bounds) {
          syncOutputSize(bounds.width, bounds.height);
        }
      },
      AUTO_CROP_COPY,
      { feedbackMode: "errors" },
    );
    return () => {
      cancelled = true;
    };
  }, [
    cropMode,
    rawUrl,
    cropOperation.reset,
    cropOperation.run,
    saveOperation.reset,
    syncOutputSize,
  ]);

  const frameBounds: CropBounds | null = useMemo(() => {
    if (!rawSize) return null;
    if (cropMode === "manual" && manualCrop) return manualCrop;
    if (cropMode === "auto" && autoBounds) return autoBounds;
    if (!(targetAspect > 0)) return null;
    return inscribeAspect(rawSize.w, rawSize.h, targetAspect);
  }, [cropMode, manualCrop, autoBounds, rawSize, targetAspect]);

  const encodeForSave = useCallback(
    async (mime: string): Promise<Blob> => {
      if (!rawUrl || !rawSize) throw new Error("No capture");
      const W = clampDim(widthNum);
      const H = clampDim(heightNum);
      // JPEG has no alpha; Transparent off flattens onto white at export.
      const flattenWhite = !transparent || mime === "image/jpeg";
      let dataUrl: string;
      if (frameBounds) {
        const cropped = await cropToRect(rawUrl, frameBounds, "image/png", 1);
        dataUrl = await resampleToSize(cropped, W, H, mime, 0.92, {
          flattenWhite,
        });
      } else if (rawSize.w === W && rawSize.h === H) {
        dataUrl = flattenWhite
          ? await flattenOnWhite(rawUrl, mime, 0.92)
          : mime === "image/png"
            ? rawUrl
            : await reencodeImage(rawUrl, mime, 0.92);
      } else {
        dataUrl = await resampleToSize(rawUrl, W, H, mime, 0.92, {
          flattenWhite,
        });
      }
      let blob = await dataUrlToBlob(dataUrl);
      blob = await embedDpi(blob, mime, dpiNum);
      return blob;
    },
    [rawUrl, rawSize, frameBounds, widthNum, heightNum, dpiNum, transparent],
  );

  const handleSave = () => {
    if (!rawUrl || busy) return;
    const anyWin = window as unknown as {
      showSaveFilePicker?: (options: {
        suggestedName?: string;
        types?: {
          description?: string;
          accept: Record<string, string[]>;
        }[];
      }) => Promise<{
        name: string;
        createWritable: () => Promise<{
          write: (data: Blob) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    };

    const mime = FORMAT_TO_MIME[format];
    const ext = FORMAT_TO_EXT[format];
    const suggestedName = filename.trim() || `molvis-screenshot.${ext}`;

    void saveOperation.run(
      async () => {
        if (typeof anyWin.showSaveFilePicker === "function") {
          const handle = await anyWin.showSaveFilePicker({
            suggestedName,
            types: [
              {
                description: `${format.toUpperCase()} image`,
                accept: { [mime]: [`.${ext}`] },
              },
            ],
          });
          const savedExt = handle.name.match(/\.([a-z0-9]+)$/i)?.[1];
          const savedMime = savedExt ? mimeForExt(savedExt) : mime;
          const blob = await encodeForSave(savedMime);
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return;
        }

        const blob = await encodeForSave(mime);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = suggestedName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      },
      { ...SAVE_COPY, successDetail: suggestedName },
    );
  };

  const onPreviewMouseDown = (e: React.MouseEvent) => {
    const img = imgRef.current;
    if (!img || !rawSize) return;
    if (e.button !== 0) return;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = ((e.clientX - rect.left) / rect.width) * 100;
    const py = ((e.clientY - rect.top) / rect.height) * 100;

    const insideFrame =
      frameBounds &&
      px >= (frameBounds.x / rawSize.w) * 100 &&
      px <= ((frameBounds.x + frameBounds.width) / rawSize.w) * 100 &&
      py >= (frameBounds.y / rawSize.h) * 100 &&
      py <= ((frameBounds.y + frameBounds.height) / rawSize.h) * 100;

    if (insideFrame && frameBounds) {
      dragStateRef.current = {
        mode: "move",
        startPctX: px,
        startPctY: py,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectW: rect.width,
        rectH: rect.height,
        baseFrame: { ...frameBounds },
      };
    } else {
      dragStateRef.current = {
        mode: "create",
        startPctX: px,
        startPctY: py,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectW: rect.width,
        rectH: rect.height,
      };
      setDraftRect({ x: px, y: py, w: 0, h: 0 });
    }
    e.preventDefault();
  };

  const onCropKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!rawSize || !frameBounds) return;
    const step = event.shiftKey ? 10 : 1;
    const isArrow = [
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
    ].includes(event.key);
    if (!isArrow) return;
    event.preventDefault();

    const next = { ...frameBounds };
    if (event.altKey) {
      if (event.key === "ArrowLeft") {
        next.width = Math.max(MIN_DIM, next.width - step);
      } else if (event.key === "ArrowRight") {
        next.width = Math.min(rawSize.w - next.x, next.width + step);
      } else if (event.key === "ArrowUp") {
        next.height = Math.max(MIN_DIM, next.height - step);
      } else if (event.key === "ArrowDown") {
        next.height = Math.min(rawSize.h - next.y, next.height + step);
      }
      syncOutputSize(next.width, next.height);
    } else {
      if (event.key === "ArrowLeft") next.x -= step;
      if (event.key === "ArrowRight") next.x += step;
      if (event.key === "ArrowUp") next.y -= step;
      if (event.key === "ArrowDown") next.y += step;
      next.x = Math.max(0, Math.min(rawSize.w - next.width, next.x));
      next.y = Math.max(0, Math.min(rawSize.h - next.height, next.y));
    }
    setManualCrop(next);
    setCropMode("manual");
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const s = dragStateRef.current;
      if (!s || !rawSize) return;
      const px = ((e.clientX - s.rectLeft) / s.rectW) * 100;
      const py = ((e.clientY - s.rectTop) / s.rectH) * 100;
      const cx = Math.max(0, Math.min(100, px));
      const cy = Math.max(0, Math.min(100, py));

      if (s.mode === "create") {
        const left = Math.min(s.startPctX, cx);
        const top = Math.min(s.startPctY, cy);
        setDraftRect({
          x: left,
          y: top,
          w: Math.abs(cx - s.startPctX),
          h: Math.abs(cy - s.startPctY),
        });
      } else {
        const dxNat = ((cx - s.startPctX) / 100) * rawSize.w;
        const dyNat = ((cy - s.startPctY) / 100) * rawSize.h;
        const maxX = rawSize.w - s.baseFrame.width;
        const maxY = rawSize.h - s.baseFrame.height;
        const newX = Math.max(0, Math.min(maxX, s.baseFrame.x + dxNat));
        const newY = Math.max(0, Math.min(maxY, s.baseFrame.y + dyNat));
        setManualCrop({
          x: newX,
          y: newY,
          width: s.baseFrame.width,
          height: s.baseFrame.height,
        });
        setCropMode("manual");
      }
    };
    const onUp = () => {
      const s = dragStateRef.current;
      if (!s || !rawSize) {
        dragStateRef.current = null;
        return;
      }
      const wasCreate = s.mode === "create";
      dragStateRef.current = null;
      if (!wasCreate) return;
      setDraftRect((current) => {
        if (!current) return null;
        const minPctW = (4 / Math.max(1, s.rectW)) * 100;
        const minPctH = (4 / Math.max(1, s.rectH)) * 100;
        if (current.w < minPctW || current.h < minPctH) return null;
        const natX = (current.x / 100) * rawSize.w;
        const natY = (current.y / 100) * rawSize.h;
        const natW = (current.w / 100) * rawSize.w;
        const natH = (current.h / 100) * rawSize.h;
        setManualCrop({ x: natX, y: natY, width: natW, height: natH });
        setCropMode("manual");
        syncOutputSize(natW, natH);
        return null;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [rawSize, syncOutputSize]);

  const clearCrop = () => {
    setManualCrop(null);
    setDraftRect(null);
    setAutoBounds(null);
    setCropMode("none");
  };

  const startManualCrop = () => {
    if (!rawSize) return;
    const insetX = rawSize.w * 0.1;
    const insetY = rawSize.h * 0.1;
    const inner = inscribeAspect(
      rawSize.w - insetX * 2,
      rawSize.h - insetY * 2,
      targetAspect,
    );
    const bounds = {
      ...inner,
      x: inner.x + insetX,
      y: inner.y + insetY,
    };
    setManualCrop(bounds);
    setDraftRect(null);
    setAutoBounds(null);
    setCropMode("manual");
    syncOutputSize(bounds.width, bounds.height);
  };

  const toggleAutoCrop = () => {
    setManualCrop(null);
    setDraftRect(null);
    setCropMode((prev) => (prev === "auto" ? "none" : "auto"));
  };

  const onWidthChange = (value: string) => {
    setWidthStr(value);
    if (!aspectLocked || !(lockedAspect > 0)) return;
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n) || n <= 0) return;
    setHeightStr(String(clampDim(Math.round(n / lockedAspect))));
  };

  const onHeightChange = (value: string) => {
    setHeightStr(value);
    if (!aspectLocked || !(lockedAspect > 0)) return;
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n) || n <= 0) return;
    setWidthStr(String(clampDim(Math.round(n * lockedAspect))));
  };

  const commitWidthBlur = () => {
    const n = Number.parseInt(widthStr, 10);
    const w = clampDim(Number.isFinite(n) ? n : MIN_DIM);
    setWidthStr(String(w));
    if (aspectLocked && lockedAspect > 0) {
      setHeightStr(String(clampDim(Math.round(w / lockedAspect))));
    }
  };

  const commitHeightBlur = () => {
    const n = Number.parseInt(heightStr, 10);
    const h = clampDim(Number.isFinite(n) ? n : MIN_DIM);
    setHeightStr(String(h));
    if (aspectLocked && lockedAspect > 0) {
      setWidthStr(String(clampDim(Math.round(h * lockedAspect))));
    }
  };

  const commitDpiBlur = () => {
    const n = Number.parseInt(dpiStr, 10);
    if (!Number.isFinite(n) || n < 1) setDpiStr("96");
    else if (n > 2400) setDpiStr("2400");
  };

  const toggleAspectLock = () => {
    if (aspectLocked) {
      setAspectLocked(false);
      return;
    }
    if (widthNum > 0 && heightNum > 0) {
      setLockedAspect(widthNum / heightNum);
    }
    setAspectLocked(true);
  };

  const handleFitView = () => {
    if (!app) return;
    const w = app.canvas.width;
    const h = app.canvas.height;
    syncOutputSize(w, h);
    setManualCrop(null);
    setDraftRect(null);
    setCropMode("none");
    void captureRef.current();
  };

  const displayFrame = useMemo<DraftRectPct | null>(() => {
    if (draftRect) return draftRect;
    if (!frameBounds || !rawSize) return null;
    return {
      x: (frameBounds.x / rawSize.w) * 100,
      y: (frameBounds.y / rawSize.h) * 100,
      w: (frameBounds.width / rawSize.w) * 100,
      h: (frameBounds.height / rawSize.h) * 100,
    };
  }, [draftRect, frameBounds, rawSize]);

  const previewAspect =
    rawSize && rawSize.w > 0 && rawSize.h > 0 ? rawSize.w / rawSize.h : 16 / 9;

  return (
    <Dialog
      open={open}
      onOpenChange={(_, { open: next }) => {
        if (!next && busy) return;
        setOpen(next);
        if (!next) {
          captureOperation.reset();
          cropOperation.reset();
          saveOperation.reset();
        }
      }}
    >
      <DialogSurface className={styles.dialogSurface}>
        <DialogBody>
          <DialogTitle
            action={
              <Tooltip content="Close dialog" relationship="label">
                <DialogTrigger action="close" disableButtonEnhancement>
                  <Button
                    disabledFocusable={busy}
                    appearance="subtle"
                    icon={<DismissRegular />}
                  />
                </DialogTrigger>
              </Tooltip>
            }
          >
            Screenshot
          </DialogTitle>
          <DialogContent>
            <fieldset
              disabled={busy}
              aria-busy={busy}
              className={styles.fieldset}
            >
              <div
                className={mergeClasses(
                  styles.row,
                  transparent ? styles.transparencyGrid : styles.surface,
                )}
              >
                {capturing && !rawUrl ? (
                  <div className={styles.column}>
                    <SpinnerIosRegular className={styles.loader2} />
                    Capturing…
                  </div>
                ) : rawUrl ? (
                  <div
                    className={styles.content}
                    style={{
                      lineHeight: 0,
                      aspectRatio: previewAspect,
                      maxWidth: "100%",
                      maxHeight: "100%",
                      width: "auto",
                      height: "auto",
                    }}
                  >
                    <img
                      ref={imgRef}
                      src={rawUrl}
                      alt="Screenshot preview"
                      draggable={false}
                      onMouseDown={onPreviewMouseDown}
                      className={styles.img}
                    />
                    {displayFrame && (
                      <>
                        <div
                          className={styles.overlay}
                          style={{
                            clipPath: `polygon(
                          0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%,
                          ${displayFrame.x}% ${displayFrame.y}%,
                          ${displayFrame.x}% ${displayFrame.y + displayFrame.h}%,
                          ${displayFrame.x + displayFrame.w}% ${displayFrame.y + displayFrame.h}%,
                          ${displayFrame.x + displayFrame.w}% ${displayFrame.y}%,
                          ${displayFrame.x}% ${displayFrame.y}%
                        )`,
                          }}
                        />
                        <Button
                          aria-label={`Adjust crop selection. X ${Math.round(frameBounds?.x ?? 0)}, Y ${Math.round(frameBounds?.y ?? 0)}, width ${Math.round(frameBounds?.width ?? 0)}, height ${Math.round(frameBounds?.height ?? 0)}. Arrow keys move; Alt plus arrow keys resize; hold Shift for 10 pixels.`}
                          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
                          className={styles.button}
                          style={{
                            left: `${displayFrame.x}%`,
                            top: `${displayFrame.y}%`,
                            width: `${displayFrame.w}%`,
                            height: `${displayFrame.h}%`,
                          }}
                          onMouseDown={onPreviewMouseDown}
                          onKeyDown={onCropKeyDown}
                          appearance="subtle"
                          size="small"
                        />
                      </>
                    )}
                    {capturing && (
                      <div className={styles.row2}>
                        <SpinnerIosRegular className={styles.loader22} />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className={styles.text}>No preview</div>
                )}

                <div className={styles.overlay2}>
                  {widthNum || "–"}×{heightNum || "–"}
                </div>

                {cropMode !== "none" && (
                  <Button
                    className={styles.button2}
                    onClick={clearCrop}
                    title="Clear crop"
                    appearance="secondary"
                    size="small"
                  >
                    <DismissRegular />
                    Clear
                  </Button>
                )}
              </div>

              <div className={styles.scrollArea}>
                <Section title="Output">
                  <div className={styles.row3}>
                    <div className={styles.content2}>
                      {(
                        [
                          ["Width", widthStr, onWidthChange, commitWidthBlur],
                          [
                            "Height",
                            heightStr,
                            onHeightChange,
                            commitHeightBlur,
                          ],
                        ] as const
                      ).map(([label, draft, change, commit]) => (
                        <div key={label} className={styles.row3}>
                          <span className={styles.text2}>{label}</span>
                          <Input
                            appearance="underline"
                            aria-label={`Screenshot ${label.toLowerCase()} in pixels`}
                            input={{ style: { textAlign: "end" } }}
                            type="number"
                            min={MIN_DIM}
                            max={MAX_DIM}
                            value={draft}
                            onChange={(e) => change(e.target.value)}
                            onBlur={commit}
                            onKeyDown={(e) => {
                              if (e.key === "Enter")
                                (e.target as HTMLInputElement).blur();
                            }}
                            className={styles.input}
                          />
                          <span className={styles.text3}>px</span>
                        </div>
                      ))}
                    </div>
                    <div className={styles.column2}>
                      <Tooltip
                        content={
                          aspectLocked
                            ? "Unlock aspect ratio"
                            : "Lock aspect ratio"
                        }
                        relationship="label"
                      >
                        <ToggleButton
                          icon={
                            aspectLocked ? (
                              <LinkRegular />
                            ) : (
                              <LinkDismissRegular />
                            )
                          }
                          checked={aspectLocked}
                          onClick={toggleAspectLock}
                          appearance="subtle"
                          size="small"
                        />
                      </Tooltip>
                      <span className={styles.text4} title="Aspect ratio">
                        {formatAspectLabel(widthNum, heightNum)}
                      </span>
                    </div>
                  </div>
                  <div className={styles.row3}>
                    <span className={styles.text2}>DPI</span>
                    <Input
                      appearance="underline"
                      aria-label="Screenshot DPI"
                      input={{ style: { textAlign: "end" } }}
                      type="number"
                      min={1}
                      max={2400}
                      value={dpiStr}
                      onChange={(e) => setDpiStr(e.target.value)}
                      onBlur={commitDpiBlur}
                      onKeyDown={(e) => {
                        if (e.key === "Enter")
                          (e.target as HTMLInputElement).blur();
                      }}
                      className={styles.input}
                    />
                  </div>
                  <Button
                    className={styles.button3}
                    onClick={handleFitView}
                    disabled={busy || !app}
                    title="Recapture at current viewport size"
                    appearance="secondary"
                    size="small"
                  >
                    {capturing ? (
                      <SpinnerIosRegular className={styles.loader23} />
                    ) : (
                      <ArrowSyncRegular />
                    )}
                    Fit view
                  </Button>
                  <Checkbox
                    label="Transparent"
                    checked={transparent}
                    onChange={(_, { checked: v }) => setTransparent(v === true)}
                  />
                </Section>

                <Section title="Crop">
                  <div className={styles.row4}>
                    <Button
                      className={styles.button4}
                      onClick={startManualCrop}
                      disabled={!rawSize || busy}
                      title="Drag on preview to set region · arrows move · Alt+arrows resize · Shift for 10px"
                      appearance="secondary"
                      size="small"
                    >
                      <CropRegular />
                      Manual
                    </Button>
                    <ToggleButton
                      checked={cropMode === "auto"}
                      className={styles.button4}
                      onClick={toggleAutoCrop}
                      disabled={busy}
                      title="Trim to non-transparent content"
                      appearance="subtle"
                      size="small"
                    >
                      <CropRegular />
                      Auto
                    </ToggleButton>
                  </div>
                </Section>

                <Section title="Save">
                  <div className={styles.row3}>
                    <span className={styles.text2}>Format</span>
                    <Select
                      appearance="underline"
                      value={format}
                      onChange={(_, { value }) => onFormatChange(value)}
                      aria-label="Screenshot format"
                      className={styles.input}
                    >
                      <option value="png">PNG</option>
                      <option value="jpg">JPEG</option>
                      <option value="webp">WebP</option>
                    </Select>
                  </div>
                  <div className={styles.row3}>
                    <span className={styles.text2}>Name</span>
                    <Input
                      appearance="underline"
                      aria-label="Screenshot filename"
                      value={filename}
                      onChange={(e) => onFilenameChange(e.target.value)}
                      className={styles.input2}
                      spellCheck={false}
                    />
                  </div>
                </Section>

                {operationFeedback && (
                  <div className={styles.content3}>
                    <ViewerOperationState {...operationFeedback} />
                  </div>
                )}
              </div>
            </fieldset>
          </DialogContent>
          <DialogActions>
            <Button
              disabled={busy}
              onClick={() => setOpen(false)}
              appearance="secondary"
              size="small"
            >
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={!rawUrl || busy}
              appearance="primary"
              size="small"
            >
              <ArrowDownloadRegular />
              {saveOperation.running
                ? "Saving…"
                : saveOperation.feedback?.phase === "success"
                  ? "Save again…"
                  : "Save…"}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({
  title,
  children,
}) => {
  const styles = useStyles();
  return (
    <div className={styles.content4}>
      <div className={styles.label2}>{title}</div>
      <div className={styles.content5}>{children}</div>
    </div>
  );
};
