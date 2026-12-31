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

/** Normalize both overlays to Babylon's six-digit RGB format. */
export function arrowColor(color: string): string {
  if (typeof color === "string") {
    if (/^#[0-9a-f]{3}$/i.test(color)) {
      return color.replace(/[0-9a-f]/gi, "$&$&");
    }
    // Both arrows historically use only the RGB channels of Color4 output.
    if (/^#[0-9a-f]{8}$/i.test(color)) {
      return color.slice(0, 7);
    }
    // Keep accepting six-digit RGB values without the optional prefix.
    if (/^#?[0-9a-f]{6}$/i.test(color)) {
      return color.startsWith("#") ? color : `#${color}`;
    }
  }
  throw new Error(
    `color must be #RGB, #RRGGBB or #RRGGBBAA, got ${JSON.stringify(color)}`,
  );
}

export function positiveSize(field: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${field} must be a positive finite number`);
  }
  return value;
}
