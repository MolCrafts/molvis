import {
  Button,
  makeStyles,
  ProgressBar,
  shorthands,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  DismissRegular,
  PlayRegular,
  SpinnerIosRegular,
} from "@fluentui/react-icons";

import type React from "react";

const useStyles = makeStyles({
  surface: {
    flexShrink: "0",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalSNudge },
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground1,
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalS,
  },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  text: {
    paddingInline: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1.4",
    color: tokens.colorNeutralForeground2,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalSNudge,
  },
  loader2: {
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    height: "14px",
    width: "14px",
    flexShrink: "0",
  },
  play: { height: "14px", width: "14px" },
  button3: { flexShrink: "0" },
});

export interface AnalysisProgress {
  completed: number;
  total: number;
}

interface AnalysisRunBarProps {
  onRun: () => void;
  /**
   * Ask the running job to stop. Given one, a Cancel control appears beside the
   * busy Run control while `running` — panels without a cancellable job leave
   * this out and the bar looks exactly as before.
   */
  onCancel?: () => void;
  /**
   * Shared frame-scope control, rendered at the top of the footer chrome.
   * Only panels whose compute actually reads the range pass one — the footer
   * padding/border lives here so no panel hand-rolls a wrapper around the bar.
   */
  scope?: React.ReactNode;
  disabled?: boolean;
  running?: boolean;
  progress?: AnalysisProgress | null;
  /** Primary label when idle, e.g. "Compute RDF" — shown in tooltip. */
  label?: string;
  /** One-line context above the button (frame count, groups…). */
  summary?: string;
  /**
   * Pre-run message (block reason, requirement). Always **above** the button
   * so the user reads it before clicking Run — never under the control.
   */
  hint?: React.ReactNode;
}

/**
 * Footer run control for the analysis side panel — and the only owner of the
 * footer chrome (border, padding, blur).
 * Stack: scope → summary → hint → Run → progress bar.
 */
export const AnalysisRunBar: React.FC<AnalysisRunBarProps> = ({
  onRun,
  onCancel,
  scope,
  disabled = false,
  running = false,
  progress = null,
  label = "Run",
  summary,
  hint,
}) => {
  const styles = useStyles();

  const pct =
    running && progress && progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : null;
  const tip = running
    ? pct !== null
      ? `Running… ${pct}%`
      : "Running…"
    : label;

  return (
    // The footer chrome is deliberately not overridable: one border, one
    // padding, one density for every compute panel.
    <div className={styles.surface}>
      {scope}

      {hint ? <div className={styles.text}>{hint}</div> : null}
      <div className={styles.row}>
        <Tooltip relationship="label" content={tip}>
          <Button
            onClick={onRun}
            disabled={disabled || running}
            aria-busy={running}
            aria-label={tip}
            appearance="primary"
            icon={
              running ? (
                <SpinnerIosRegular className={styles.loader2} aria-hidden />
              ) : (
                <PlayRegular />
              )
            }
          />
        </Tooltip>
        {summary ? <p className={styles.truncated}>{summary}</p> : null}
        {/* Cancel sits next to the spinner, not in place of it: the running
            state stays readable while the job winds down. */}
        {running && onCancel ? (
          <Tooltip relationship="label" content="Cancel">
            <Button
              className={styles.button3}
              onClick={onCancel}
              aria-label="Cancel run"
              appearance="secondary"
              size="small"
              icon={<DismissRegular className={styles.play} />}
            />
          </Tooltip>
        ) : null}
      </div>
      {running ? (
        <ProgressBar
          aria-label="Compute progress"
          value={pct ?? undefined}
          max={100}
        />
      ) : null}
    </div>
  );
};
