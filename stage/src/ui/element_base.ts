// Stage modes and modifiers are also imported in Node. A null base lets the
// module load there while keeping element construction browser-only.
export const StageElement = globalThis.HTMLElement ?? null;
