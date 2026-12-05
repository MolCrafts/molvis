/** Plain 2D geometry shared by the board, its snapping and annotations. */

export interface Point {
  x: number;
  y: number;
}

export function unit(v: Point, fallback: Point): Point {
  const length = Math.hypot(v.x, v.y);
  if (length < 1e-9) return fallback;
  return { x: v.x / length, y: v.y / length };
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function rotate(p: Point, about: Point, angle: number): Point {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = p.x - about.x;
  const dy = p.y - about.y;
  return { x: about.x + dx * cos - dy * sin, y: about.y + dx * sin + dy * cos };
}
