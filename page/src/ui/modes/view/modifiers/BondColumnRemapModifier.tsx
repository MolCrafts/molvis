import {
  Divider,
  Field,
  Input,
  Label,
  makeStyles,
  Select,
  tokens,
} from "@fluentui/react-components";

import {
  bondsIntegerColumns,
  type BondColumnRemapModifier as CoreModifier,
  type Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalL },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightRegular,
  },
  select: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorStatusDangerForeground1,
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  input: {
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
  },
});

interface Props {
  modifier: CoreModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Remapping bond columns…",
  success: "Bond columns remapped",
  error: "Could not remap bond columns",
};

/**
 * Candidate endpoint columns, read from the frame this modifier's own source
 * contributes rather than the composed system frame.
 *
 * The composed frame has already been through this modifier, so it carries
 * `atomi`/`atomj` — offering those back as sources would let the user map the
 * modifier's own output onto its input. The source frame is the pre-remap
 * truth. Falls back to the system frame for a modifier with no source owner.
 */
function endpointCandidates(
  app: Molvis | null,
  modifier: CoreModifier,
): string[] {
  if (!app) return [];
  const owner = app.modifierPipeline
    .sources()
    .find((s) => s.id === modifier.sourceOwnerId);
  if (owner) {
    try {
      return bondsIntegerColumns(owner.cachedFrame);
    } catch {
      // `cachedFrame` throws before the source has preloaded; fall through.
    }
  }
  const frame = app.system.frame;
  return frame ? bondsIntegerColumns(frame) : [];
}

/**
 * Which columns of a bonds block hold the two endpoints.
 *
 * A LAMMPS `dump local` overlay is mapped without asking
 * (`inferBondColumnMapping` claims `batom1`/`batom2` at load time), so this
 * panel is normally a read-back of that inference — and the one place to
 * correct it, or to map a bonds block whose columns molvis could not name.
 */
export const BondColumnRemapModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );

  const mapping = modifier.mapping;
  const [offsetDraft, setOffsetDraft] = useState(String(mapping.offset));
  const candidates = endpointCandidates(app, modifier);
  // A mapping already in force may name a column the current frame no longer
  // has (source swapped underneath). Keep it selectable so the panel shows
  // the truth rather than silently blanking.
  const options = [
    ...new Set(
      [...candidates, mapping.atomiSource, mapping.atomjSource].filter(Boolean),
    ),
  ];
  const sameColumn =
    mapping.atomiSource !== "" && mapping.atomiSource === mapping.atomjSource;

  const setEndpoint = (key: "atomiSource" | "atomjSource", column: string) => {
    modifier.mapping = { ...modifier.mapping, [key]: column };
    applyPipeline({ fullRebuild: true });
  };

  const commitOffset = (value: string) => {
    const numeric = Number(value);
    if (!Number.isInteger(numeric)) {
      setOffsetDraft(String(mapping.offset));
      return;
    }
    if (numeric === mapping.offset) return;
    modifier.mapping = { ...modifier.mapping, offset: numeric };
    applyPipeline({ fullRebuild: true });
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <Field
        className={styles.content}
        label={{ children: "First atom", className: styles.label }}
      >
        <Select
          appearance="underline"
          value={mapping.atomiSource}
          onChange={(_, { value: v }) => setEndpoint("atomiSource", v)}
          id="bond-remap-atomi"
          aria-label="First bond endpoint column"
          className={styles.select}
        >
          {options.map((column) => (
            <option key={column} value={column}>
              {column}
            </option>
          ))}
        </Select>
      </Field>

      <div className={styles.content}>
        <Label htmlFor="bond-remap-atomj" className={styles.label}>
          Second atom
        </Label>
        <Select
          appearance="underline"
          value={mapping.atomjSource}
          onChange={(_, { value: v }) => setEndpoint("atomjSource", v)}
          id="bond-remap-atomj"
          aria-label="Second bond endpoint column"
          className={styles.select}
        >
          {options.map((column) => (
            <option key={column} value={column}>
              {column}
            </option>
          ))}
        </Select>
        {sameColumn && (
          <p className={styles.text}>
            Both endpoints read the same column — every bond joins an atom to
            itself.
          </p>
        )}
      </div>

      <Divider />

      <div className={styles.content}>
        <Label htmlFor="bond-remap-offset" className={styles.label2}>
          Row offset (no id column)
        </Label>
        <Input
          appearance="underline"
          id="bond-remap-offset"
          aria-label="Bond endpoint row offset"
          input={{ style: { textAlign: "end" } }}
          type="number"
          step="1"
          value={offsetDraft}
          onChange={(e) => setOffsetDraft(e.target.value)}
          onBlur={(e) => commitOffset(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitOffset(offsetDraft);
          }}
          className={styles.input}
        />
        <p className={styles.label2}>
          Endpoints are looked up in the atoms block's <code>id</code> column.
          This offset is used only when the atoms have no <code>id</code>, where
          the values are row indices instead — <code>-1</code> for 1-based
          files.
        </p>
      </div>
    </fieldset>
  );
};
