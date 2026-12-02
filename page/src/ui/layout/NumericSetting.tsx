import { Field, Input } from "@fluentui/react-components";

import { useState } from "react";
import { resolveNumericDraft } from "./numeric-setting";

interface NumericSettingProps {
  label: string;
  hint?: string;
  unit?: string;
  inline?: boolean;
  disabled?: boolean;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (next: number) => void;
}

/** Keep partial edits local. Expensive scene updates run once per committed change. */
export function NumericSetting({
  label,
  hint,
  unit,
  inline,
  disabled,
  value,
  min,
  max,
  step,
  onCommit,
}: NumericSettingProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const next = resolveNumericDraft(draft, value, min, max, step);
    setDraft(null);
    if (next !== value) onCommit(next);
  };
  const input = (
    <Input
      appearance="underline"
      aria-label={inline ? label : undefined}
      disabled={disabled}
      input={{ style: { textAlign: "end" } }}
      type="number"
      contentAfter={unit}
      value={draft ?? String(value)}
      min={min}
      max={max}
      step={step ?? "any"}
      onChange={(_, data) => setDraft(data.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape" && draft !== null) {
          event.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
  return inline ? (
    input
  ) : (
    <Field label={label} hint={hint}>
      {input}
    </Field>
  );
}
