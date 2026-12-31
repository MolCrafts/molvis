import type { Vec3 } from "./types";

export function arrowEndpoint(field: "from" | "to", value: Vec3): Vec3 {
  if (
    (!Array.isArray(value) && !ArrayBuffer.isView(value)) ||
    value.length !== 3 ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1]) ||
    !Number.isFinite(value[2])
  ) {
    throw new Error(`${field} must contain three finite numbers`);
  }
  return [value[0], value[1], value[2]];
}

/** Babylon's FromHexString needs a leading # and six digits. */
export function arrowColor(color: string): string {
  if (typeof color === "string") {
    if (/^#[0-9a-f]{3}$/i.test(color)) {
      return color.replace(/[0-9a-f]/gi, "$&$&");
    }
    // Keep accepting six-digit RGB values without the optional prefix.
    if (/^#?[0-9a-f]{6}$/i.test(color)) {
      return color.startsWith("#") ? color : `#${color}`;
    }
  }
  throw new Error(
    `color must be #RGB or #RRGGBB, got ${JSON.stringify(color)}`,
  );
}

export function positiveSize(field: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${field} must be a positive finite number`);
  }
  return value;
}
