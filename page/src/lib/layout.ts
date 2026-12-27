export const SIDE_PANEL_MIN = "20rem";
export const SIDE_PANEL_MAX = "24rem";
export const SIDE_PANEL_DEFAULT = 360;
export const INLINE_PANEL_BREAKPOINT = 1280;
export const COARSE_POINTER_INLINE_PANEL_BREAKPOINT = 1580;

export const RESIZE_MIN_HEIGHT_PX = 100;

/** Fraction of the container a drag-resized panel may occupy. */
export const RESIZE_MAX_HEIGHT_RATIO = 0.55;

/** Height step for ArrowUp / ArrowDown on a resize handle. */
export const RESIZE_KEYBOARD_STEP_PX = 16;

/**
 * Largest height a drag-resized panel may take inside `containerHeight`.
 * Never below {@link RESIZE_MIN_HEIGHT_PX}, so a short container still
 * yields a usable panel rather than a zero-height sliver.
 */
export function maxResizeHeight(containerHeight: number): number {
  return Math.max(
    RESIZE_MIN_HEIGHT_PX,
    Math.floor(containerHeight * RESIZE_MAX_HEIGHT_RATIO),
  );
}

/** Clamp a dragged height into `[min, maxResizeHeight(containerHeight)]`. */
export function clampResizeHeight(
  desired: number,
  containerHeight: number,
  minHeight: number = RESIZE_MIN_HEIGHT_PX,
): number {
  const maxH = maxResizeHeight(containerHeight);
  return Math.max(Math.min(minHeight, maxH), Math.min(desired, maxH));
}

// A notebook can deny storage. Resizing still works for the current mount.
export const layoutStorage = {
  getItem(key: string) {
    try {
      const text = localStorage.getItem(key);
      if (text) {
        const layout: unknown = JSON.parse(text);
        if (
          layout &&
          typeof layout === "object" &&
          !Array.isArray(layout) &&
          Object.values(layout).every(
            (size) => typeof size === "number" && Number.isFinite(size),
          )
        )
          return text;
      }
    } catch {
      /* Unavailable or damaged layout. */
    }
    return null;
  },
  setItem(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Storage is optional. */
    }
  },
};
