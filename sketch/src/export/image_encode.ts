import {
  type CropBounds,
  clampCropBounds,
  embedDpi,
} from "@molcrafts/molvis-core/image-crop";

const EXPORT_FORMATS = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
};
type Format = keyof typeof EXPORT_FORMATS;
function imageExportFormat(filename: string): Format | undefined {
  const extension = filename.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if ("jpeg" === extension) return "jpg";
  if (
    "png" === extension ||
    "jpg" === extension ||
    "webp" === extension ||
    "svg" === extension
  )
    return extension;
}
function inscribeAspect(viewW: number, viewH: number, targetAspect: number) {
  if (!(targetAspect > 0) || !Number.isFinite(targetAspect))
    return {
      x: 0,
      y: 0,
      width: viewW,
      height: viewH,
    };
  const viewAspect = viewW / viewH;
  if (targetAspect >= viewAspect) {
    const w = viewW;
    const h = w / targetAspect;
    return {
      x: 0,
      y: (viewH - h) / 2,
      width: w,
      height: h,
    };
  }
  const h = viewH;
  const w = h * targetAspect;
  return {
    x: (viewW - w) / 2,
    y: 0,
    width: w,
    height: h,
  };
}
function vectorImageExport(
  markup: string,
  frame: CropBounds,
  width: number,
  height: number,
  transparent: boolean,
) {
  const { x, y, width: cropWidth, height: cropHeight } = frame;
  const paper = transparent
    ? ""
    : `<rect x="${x}" y="${y}" width="${cropWidth}" height="${cropHeight}" fill="#fff"/>`;
  return new Blob(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${cropWidth} ${cropHeight}" preserveAspectRatio="none">${paper}${markup}</svg>`,
    ],
    {
      type: EXPORT_FORMATS.svg,
    },
  );
}
async function encodeImageExport(
  markup: string,
  image: HTMLImageElement,
  bounds: CropBounds,
  settings: {
    width: number;
    height: number;
    format: Format;
    transparent: boolean;
    dpi: number;
  },
) {
  const { width, height, format, transparent, dpi } = settings;
  const mime = EXPORT_FORMATS[format];
  const frame = clampCropBounds(
    bounds,
    image.naturalWidth,
    image.naturalHeight,
  );
  if ("svg" === format) {
    return vectorImageExport(markup, frame, width, height, transparent);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas is unavailable for image export");
  if (!transparent || "jpg" === format) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(
    image,
    frame.x,
    frame.y,
    frame.width,
    frame.height,
    0,
    0,
    width,
    height,
  );
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (value) => {
        if (value?.type === mime) resolve(value);
        else
          reject(
            new Error(`Image encoding failed for ${format.toUpperCase()}`),
          );
      },
      mime,
      0.92,
    );
  });
  return embedDpi(blob, mime, dpi);
}

export { EXPORT_FORMATS, encodeImageExport, imageExportFormat, inscribeAspect };
