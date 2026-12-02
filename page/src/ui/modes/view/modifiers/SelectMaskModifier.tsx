import {
  Button,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ArrowUploadRegular, DismissRegular } from "@fluentui/react-icons";
import {
  type SelectMaskModifier as CoreSelectMaskModifier,
  MASK_FILE_ACCEPT,
  MaskFileSyntaxError,
  type Molvis,
} from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { chooseFile } from "@/lib/choose-file";
import { SelectionHighlightColor } from "./SelectionHighlightColor";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: { display: "none" },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalXS,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  text: {
    paddingInline: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    paddingInline: tokens.spacingHorizontalXS,
    paddingTop: tokens.spacingVerticalXXS,
  },
  button: {
    height: "24px",
    minWidth: "0px",
    flex: "1",
    justifyContent: "flex-start",
    gap: tokens.spacingHorizontalSNudge,
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  fileUp: { height: "14px", width: "14px", flexShrink: "0" },
  truncated2: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

interface Props {
  modifier: CoreSelectMaskModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Applying the mask selection…",
  success: "Mask selection applied",
  error: "Could not apply the mask selection",
};

/**
 * Property panel for {@link CoreSelectMaskModifier}. Loads a MolVis mask file
 * (`.mask`) and replaces the selector's atom-id set; parse errors are shown
 * inline instead of being silently dropped.
 */
export const SelectMaskModifier: React.FC<Props> = ({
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
  const [error, setError] = useState<string | null>(null);

  const loadText = (text: string, sourceName?: string) => {
    try {
      modifier.setMaskText(text, sourceName ? { sourceName } : undefined);
    } catch (e) {
      const message =
        e instanceof MaskFileSyntaxError
          ? e.message
          : "Could not parse the mask file";
      setError(message);
      return;
    }
    setError(null);
    applyPipeline();
  };

  const pick = () =>
    chooseFile(MASK_FILE_ACCEPT, async (file) => {
      let text: string;
      try {
        text = await file.text();
      } catch {
        const message = "Could not read the mask file";
        setError(message);
        return;
      }
      loadText(text, file.name);
    });

  const clear = () => {
    loadText("");
  };

  const loaded = modifier.sourceLabel !== null || modifier.ids.length > 0;
  const summary =
    modifier.ids.length > 0
      ? `${modifier.ids.length.toLocaleString()} atoms selected`
      : "Empty mask";

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {modifier.sourceLabel ? (
        <p className={styles.truncated} title={modifier.sourceLabel}>
          {modifier.sourceLabel}
        </p>
      ) : null}

      <p className={styles.text}>
        {summary}
        {modifier.expectedCount !== null
          ? ` · file declares ${modifier.expectedCount.toLocaleString()} atoms`
          : ""}
      </p>

      {error ? (
        <ErrorBar sentence="Could not apply the selection." detail={error} />
      ) : null}

      <div className={styles.row}>
        <Button
          className={styles.button}
          onClick={pick}
          title={loaded ? "Replace mask" : "Load mask file"}
          appearance="primary"
          size="small"
        >
          <ArrowUploadRegular className={styles.fileUp} />
          <span className={styles.truncated2}>
            {loaded ? "Replace mask…" : "Load mask file…"}
          </span>
        </Button>
        {loaded ? (
          <Tooltip content="Clear mask" relationship="label">
            <Button
              icon={<DismissRegular />}
              onClick={clear}
              appearance="subtle"
              size="small"
            />
          </Tooltip>
        ) : null}
      </div>

      <SelectionHighlightColor
        modifier={modifier}
        app={app}
        onUpdate={onUpdate}
      />
    </fieldset>
  );
};
