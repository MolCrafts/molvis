import {
  Button,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import {
  CheckmarkRegular,
  InfoRegular,
  SpinnerIosRegular,
  WarningRegular,
} from "@fluentui/react-icons";
import type { Molvis } from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";

import { useStatusMessage } from "@/hooks/useStatusMessage";
import type { StatusReportType } from "@/lib/status-report";

const useStyles = makeStyles({
  content: { width: "12px", height: "12px", flexShrink: "0" },
  alertTriangle: { color: tokens.colorStatusWarningForeground1 },
  check: { color: tokens.colorStatusSuccessForeground1 },
  loader2: {
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    color: tokens.colorNeutralForeground2,
  },
  info: { color: tokens.colorNeutralForeground2 },
  column: {
    display: "inline-flex",
    maxWidth: "min(36rem, 100%)",
    boxSizing: "border-box",
    minWidth: "0px",
    flexDirection: "column",
    gap: tokens.spacingHorizontalXS,
  },
  content2: {
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    paddingInline: tokens.spacingHorizontalM,
    paddingBlock: tokens.spacingVerticalSNudge,
  },

  surface2: { backgroundColor: tokens.colorStatusWarningBackground1 },
  surface3: { backgroundColor: tokens.colorStatusSuccessBackground1 },
  surface4: { backgroundColor: tokens.colorNeutralBackground1 },
  content3: {
    display: "inline-flex",
    minWidth: "0px",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingHorizontalSNudge,
    textAlign: "center",
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1.4",
  },
  message: { minWidth: 0, whiteSpace: "normal", overflowWrap: "anywhere" },
  surface5: {
    marginInline: "auto",
    height: "1px",
    width: "100%",
    maxWidth: "12rem",
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralForeground1} 15%, transparent)`,
  },
  surface6: {
    height: "1px",
    backgroundColor: `color-mix(in oklab, ${tokens.colorBrandForeground1} 80%, transparent)`,
    transitionProperty: "width",
    transitionTimingFunction: tokens.curveDecelerateMid,
    transitionDuration: "150ms",
  },
  button: {
    pointerEvents: "auto",
    height: "auto",
    maxWidth: "100%",
    cursor: "pointer",
    backgroundColor: "transparent",
    padding: 0,
    fontWeight: tokens.fontWeightRegular,
    ":hover": { backgroundColor: "transparent" },
  },
  // The host layer lets the canvas take the pointer; a failure has controls.
  failure: { pointerEvents: "auto", maxWidth: "100%" },
  row: {
    pointerEvents: "none",
    display: "flex",
    width: "100%",
    justifyContent: "center",
  },
});

function ActivityIcon({
  type,
  progress,
}: {
  type: StatusReportType;
  progress?: number;
}) {
  const styles = useStyles();

  const className = styles.content;
  if (type === "warning") {
    return (
      <WarningRegular
        className={mergeClasses(className, styles.alertTriangle)}
      />
    );
  }
  if (type === "success") {
    return (
      <CheckmarkRegular className={mergeClasses(className, styles.check)} />
    );
  }
  if (progress !== undefined) {
    return (
      <SpinnerIosRegular className={mergeClasses(className, styles.loader2)} />
    );
  }
  return <InfoRegular className={mergeClasses(className, styles.info)} />;
}

/**
 * Canvas status tip — single bottom-center chip.
 *
 * One message at a time (state replaces, never stacks). Solid chip background
 * so text never double-exposes against the canvas. Host should place this in
 * the bottom HUD stack so it cannot collide with the trajectory filmstrip.
 */
export function ViewerStatusOverlay({ app }: { app: Molvis | null }) {
  const styles = useStyles();

  const { activity, dismissActivity } = useStatusMessage(app);

  if (!activity.text) return null;

  if (activity.type === "error")
    return (
      <div key={activity.pulse} className={styles.failure}>
        <ErrorBar
          sentence={
            activity.detail
              ? activity.text.replace(/([^.?!])$/, "$1.")
              : "The viewer operation failed."
          }
          explanation={activity.explanation}
          detail={activity.detail ?? activity.text}
          dismiss={dismissActivity}
        />
      </div>
    );
  const isAlert = activity.type === "warning";
  const pct =
    activity.progress !== undefined && Number.isFinite(activity.progress)
      ? Math.max(0, Math.min(100, activity.progress))
      : null;

  const chip = (
    <div
      key={activity.pulse}
      className={mergeClasses(
        styles.column,
        styles.content2,
        activity.type === "warning"
          ? styles.surface2
          : activity.type === "success"
            ? styles.surface3
            : styles.surface4,
      )}
    >
      <span className={styles.content3}>
        <ActivityIcon type={activity.type} progress={activity.progress} />
        <span className={styles.message}>{activity.text}</span>
      </span>
      {pct !== null && (
        <div className={styles.surface5} aria-hidden>
          <div className={styles.surface6} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );

  const content = isAlert ? (
    <Button
      className={styles.button}
      title="Click to dismiss"
      onClick={dismissActivity}
      appearance="subtle"
      size="small"
    >
      {chip}
    </Button>
  ) : (
    chip
  );

  return (
    <div role="status" aria-live="polite" className={styles.row}>
      {content}
    </div>
  );
}
