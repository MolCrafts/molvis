import { Field, Input, makeStyles, tokens } from "@fluentui/react-components";

import type {
  ExpressionSelectionModifier as CoreExpressionModifier,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { SelectionHighlightColor } from "./SelectionHighlightColor";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
    paddingInline: tokens.spacingHorizontalXS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: {
    height: "24px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input2: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface ModifierProps {
  modifier: CoreExpressionModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Applying the selection expression…",
  success: "Selection expression applied",
  error: "Could not apply the selection expression",
};

export const ExpressionSelectionModifier: React.FC<ModifierProps> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const [expression, setExpression] = useState(modifier.expression);
  const [name, setName] = useState(modifier.selectionName || "");
  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );

  const handleApply = () => {
    if (!app || pipelineRunning) return;
    modifier.expression = expression;
    modifier.selectionName = name || undefined;
    applyPipeline();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <Field
        className={styles.content}
        label={{ children: "Expression", className: styles.label }}
      >
        <Input
          appearance="underline"
          id="expr-input"
          value={expression}
          onChange={(e) => setExpression(e.target.value)}
          placeholder="element C and x > 5"
          className={styles.input}
          title="Atom columns (name, res_name, charge, x …), element, index; and / or / not, within R of, bonded, byres, bymol, $Selection"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              handleApply();
              e.currentTarget.blur();
            }
          }}
          onBlur={handleApply}
        />
      </Field>

      <Field
        className={styles.content}
        label={{ children: "Name", className: styles.label }}
      >
        <Input
          appearance="underline"
          id="name-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Optional"
          className={styles.input2}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              handleApply();
              e.currentTarget.blur();
            }
          }}
          onBlur={handleApply}
        />
      </Field>

      <SelectionHighlightColor
        modifier={modifier}
        app={app}
        onUpdate={onUpdate}
      />
    </fieldset>
  );
};
