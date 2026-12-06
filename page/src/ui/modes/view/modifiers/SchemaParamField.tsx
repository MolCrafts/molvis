import {
  Button,
  Field,
  Input,
  makeStyles,
  Select,
  Switch,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import { defaultOf, type ParamSpec } from "@molcrafts/molvis-stage";
import { useState } from "react";
import { NumericSetting } from "@/ui/layout/NumericSetting";
import { OPAQUE_WHITE } from "@/ui/layout/scene-backgrounds";
import { ModifierColor } from "./ModifierColor";
import { modifierFieldGrid } from "./modifier-field-grid";

const useStyles = makeStyles({
  group: {
    border: "none",
    margin: 0,
    padding: 0,
    paddingLeft: tokens.spacingHorizontalS,
    borderLeft: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  legend: {
    fontSize: tokens.fontSizeBase300,
    color: tokens.colorNeutralForeground2,
    marginBottom: tokens.spacingVerticalXS,
  },
  vector: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalS,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  item: {
    display: "flex",
    alignItems: "flex-start",
    gap: tokens.spacingHorizontalXS,
  },
  itemBody: { flex: 1, minWidth: 0 },
});

interface FieldProps {
  name: string;
  spec: ParamSpec;
  value: unknown;
  disabled: boolean;
  /** Commit a new value for this field. */
  onCommit: (value: unknown) => void;
}

/** Text with a local draft, committed on Enter or blur. */
function TextSetting({
  label,
  hint,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  hint?: string;
  value: string;
  disabled: boolean;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== value) onCommit(draft);
  };
  return (
    <Field label={label} hint={hint}>
      <Input
        appearance="underline"
        disabled={disabled}
        value={draft ?? value}
        onChange={(_, data) => setDraft(data.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") setDraft(null);
        }}
      />
    </Field>
  );
}

/** One declared parameter, drawn by its kind. */
export function SchemaParamField({
  name,
  spec,
  value,
  disabled,
  onCommit,
}: FieldProps) {
  const styles = useStyles();
  const label = spec.label || name;
  // "None" is an empty field; clearing a nullable field commits null.
  if ((spec.kind === "number" || spec.kind === "string") && spec.nullable) {
    return (
      <TextSetting
        label={label}
        hint={spec.description}
        value={value === null ? "" : String(value)}
        disabled={disabled}
        onCommit={(draft) =>
          onCommit(
            draft.trim() === ""
              ? null
              : spec.kind === "number"
                ? Number(draft)
                : draft,
          )
        }
      />
    );
  }
  switch (spec.kind) {
    case "number":
      return (
        <NumericSetting
          label={label}
          hint={spec.description}
          unit={spec.unit}
          disabled={disabled}
          value={value as number}
          min={spec.min}
          max={spec.max}
          step={spec.step ?? (spec.integer ? 1 : undefined)}
          onCommit={onCommit}
        />
      );
    case "boolean":
      return (
        <Switch
          label={label}
          disabled={disabled}
          checked={value as boolean}
          onChange={(_, data) => onCommit(data.checked)}
        />
      );
    case "enum":
      return (
        <Field label={label} hint={spec.description}>
          <Select
            appearance="underline"
            disabled={disabled}
            value={value as string}
            onChange={(_, data) => onCommit(data.value)}
          >
            {spec.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        </Field>
      );
    case "string":
    case "expression":
    case "element":
      return (
        <TextSetting
          label={label}
          hint={spec.description}
          value={value as string}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case "color":
      return (
        <div className={styles.row}>
          <span>{label}</span>
          <ModifierColor
            label={label}
            // A null color follows the theme; the picker starts from white.
            value={(value as string | null) ?? OPAQUE_WHITE}
            disabled={disabled}
            onChange={onCommit}
          />
        </div>
      );
    case "vector3": {
      const vector = value as [number, number, number];
      return (
        <Field label={label} hint={spec.description}>
          <div className={styles.vector}>
            {(["x", "y", "z"] as const).map((axis, i) => (
              <NumericSetting
                key={axis}
                inline
                label={`${label} ${axis}`}
                disabled={disabled}
                value={vector[i]}
                onCommit={(next) =>
                  onCommit(vector.map((v, j) => (j === i ? next : v)))
                }
              />
            ))}
          </div>
        </Field>
      );
    }
    case "record": {
      const record = value as Record<string, unknown>;
      return (
        <fieldset className={styles.group}>
          <legend className={styles.legend}>{label}</legend>
          {Object.entries(spec.fields).map(([key, field]) => (
            <SchemaParamField
              key={key}
              name={key}
              spec={field}
              value={record[key]}
              disabled={disabled}
              onCommit={(next) => onCommit({ [key]: next })}
            />
          ))}
        </fieldset>
      );
    }
    case "list":
      return (
        <ListField
          label={label}
          spec={spec}
          items={value as unknown[]}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case "json":
      // Free-form command input (a wire frame, a patch); no modifier
      // declares one, so a form never draws it.
      return null;
  }
}

/** A list: one row per item, with add and remove. */
function ListField({
  label,
  spec,
  items,
  disabled,
  onCommit,
}: {
  label: string;
  spec: Extract<ParamSpec, { kind: "list" }>;
  items: unknown[];
  disabled: boolean;
  onCommit: (value: unknown) => void;
}) {
  const styles = useStyles();
  // A record item patch names only the field that changed.
  const replace = (index: number, next: unknown) =>
    onCommit(
      items.map((item, i) =>
        i !== index
          ? item
          : spec.item.kind === "record"
            ? { ...(item as object), ...(next as object) }
            : next,
      ),
    );
  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>{label}</legend>
      {items.map((item, index) => (
        // Items have no identity of their own; order is the identity.
        // biome-ignore lint/suspicious/noArrayIndexKey: positional list
        <div key={index} className={styles.item}>
          <div className={styles.itemBody}>
            <SchemaParamField
              name={`${index + 1}`}
              spec={spec.item}
              value={item}
              disabled={disabled}
              onCommit={(next) => replace(index, next)}
            />
          </div>
          <Tooltip
            content={`Remove ${label} ${index + 1}`}
            relationship="label"
          >
            <Button
              appearance="subtle"
              icon={<DeleteRegular />}
              disabled={disabled}
              onClick={() => onCommit(items.filter((_, i) => i !== index))}
            />
          </Tooltip>
        </div>
      ))}
      <Button
        appearance="subtle"
        icon={<AddRegular />}
        disabled={disabled}
        onClick={() => onCommit([...items, defaultOf(spec.item)])}
      >
        Add
      </Button>
    </fieldset>
  );
}
