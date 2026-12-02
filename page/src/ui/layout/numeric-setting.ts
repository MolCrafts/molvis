/** Resolve a completed draft to a finite setting on its allowed step grid. */
export function resolveNumericDraft(
  draft: string,
  current: number,
  min?: number,
  max?: number,
  step?: number,
) {
  const parsed = Number(draft);
  if (!draft.trim() || !Number.isFinite(parsed)) return current;
  const origin = min ?? 0;
  const rounded =
    step && step > 0
      ? Number(
          (origin + Math.round((parsed - origin) / step) * step).toPrecision(
            15,
          ),
        )
      : parsed;
  return Math.max(min ?? -Infinity, Math.min(max ?? Infinity, rounded));
}
