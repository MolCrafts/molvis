import { Field, makeStyles, Select, tokens } from "@fluentui/react-components";

import {
  listRepresentations,
  type Molvis,
  type RepresentationStyle,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useEffect, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    width: "64px",
    flexShrink: "0",
  },
  select: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    flex: "1",
    minWidth: "0px",
  },
});

interface RepresentationSelectRowProps {
  app: Molvis | null;
}

const REPRESENTATION_COPY = {
  running: "Changing the representation…",
  success: "Representation updated",
  error: "Could not change the representation",
};

/**
 * Style dropdown bound to the global StyleManager representation.
 * Mounted inside DrawAtom / DrawBond modifier panels — both write
 * through `app.setRepresentation(id)` and subscribe to
 * `representation-change` so any panel (or RPC caller) flips the
 * current style and the others see it on their next render.
 *
 * Labels are presentation-only; the public API always uses stable slugs.
 */
export const RepresentationSelectRow: React.FC<
  RepresentationSelectRowProps
> = ({ app }) => {
  const styles = useStyles();

  const { run, running } = usePipelineOperation();
  const [id, setId] = useState(
    () => app?.styleManager.getRepresentation().id ?? "ball-and-stick",
  );

  useEffect(() => {
    if (!app) return;
    const current = app.styleManager.getRepresentation();
    setId(current.id);
    const onChange = (repr: RepresentationStyle) => {
      setId(repr.id);
    };
    app.events.on("representation-change", onChange);
    return () => {
      app.events.off("representation-change", onChange);
    };
  }, [app]);

  if (!app) return null;

  return (
    <fieldset
      disabled={running}
      aria-busy={running}
      className={styles.fieldset}
    >
      <Field
        className={styles.row}
        label={{ children: "Shape", className: styles.label }}
      >
        <Select
          appearance="underline"
          value={id}
          onChange={(_, { value: v }) => {
            const next = listRepresentations().find((r) => r.id === v);
            if (!next) return;
            void run(() => app.setRepresentation(next.id), REPRESENTATION_COPY);
          }}
          className={styles.select}
          aria-label="Representation"
        >
          {listRepresentations().map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </Field>
    </fieldset>
  );
};
