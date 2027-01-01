import {
  Button,
  makeStyles,
  shorthands,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import { useReportOperationStatus } from "@/hooks/useReportOperationStatus";
import { useViewerOperation } from "@/hooks/useViewerOperation";
import { useTrajectoryLength } from "@/ui/layout/analysis/useAnalysisHooks";
import { NumericSetting } from "@/ui/layout/NumericSetting";

import {
  canEncodeVideo,
  recordTrajectoryVideo,
  recordTurntableVideo,
} from "./gif-encode";

const useStyles = makeStyles({
  column: {
    position: "absolute",
    top: "3.25rem",
    left: "8px",
    zIndex: "20",
    display: "flex",
    width: "min(14rem, calc(100% - 2rem))",
    maxHeight: "calc(100% - 4rem)",
    overflowY: "auto",
    boxSizing: "border-box",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusLarge,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground1,
    padding: tokens.spacingHorizontalS,
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  row2: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingTop: tokens.spacingVerticalXS,
  },
  range: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalXS,
    "& input": { minWidth: 0 },
  },
  toggleButton: { flex: "1" },
});

interface CameraTrajectoryOverlayProps {
  app: Molvis | null;
}

/**
 * Camera-trajectory editor + preview, shown as a floating panel in the
 * fullscreen (canvas-only) view. Fullscreen is the "compose a shot" mode, so
 * the turntable controls live here rather than in the sidebar.
 *
 * Preview drives the dedicated animation camera; the panel stops any running
 * preview on unmount, so leaving fullscreen always restores the user's
 * interactive view.
 */
export const CameraTrajectoryOverlay: React.FC<
  CameraTrajectoryOverlayProps
> = ({ app }) => {
  const styles = useStyles();

  const [duration, setDuration] = useState(8);
  const [revolutions, setRevolutions] = useState(1);
  const [fps, setFps] = useState(30);
  const [previewing, setPreviewing] = useState(false);
  const length = useTrajectoryLength(app);
  const [first, setFirst] = useState(1);
  const [end, setEnd] = useState<number | null>(null);
  const last = end ?? length;
  const [step, setStep] = useState(1);
  const recording = useRef<AbortController | null>(null);
  const { feedback, running: exporting, run, reset } = useViewerOperation();
  useReportOperationStatus(feedback);

  useEffect(() => {
    const cancel = () => recording.current?.abort();
    const off = app?.events.on("trajectory-change", cancel);
    return () => {
      off?.();
      cancel();
      app?.world.cameraAnimator.stop();
    };
  }, [app]);

  if (!app) {
    return (
      <div className={styles.column}>
        <ViewerOperationState
          phase="loading"
          message="Loading camera controls…"
        />
      </div>
    );
  }

  const videoAvailable = canEncodeVideo(app.canvas);
  const animator = app.world.cameraAnimator;
  const onPreviewToggle = () => {
    reset();
    if (previewing) animator.stop();
    else animator.play(animator.buildTurntable({ duration, revolutions }));
    setPreviewing(!previewing);
  };

  const onExport = async (kind: "turntable" | "trajectory") => {
    if (recording.current) return;
    if (previewing) onPreviewToggle();
    const controller = new AbortController();
    recording.current = controller;
    const { signal } = controller;
    // Block pointer and canvas keyboard shortcuts while the recorder owns the view.
    const inert = app.canvas.inert;
    app.canvas.inert = true;
    try {
      await run(
        () =>
          kind === "trajectory"
            ? recordTrajectoryVideo(app, {
                first: first - 1,
                last: last - 1,
                step,
                fps,
                signal,
              })
            : recordTurntableVideo(app, { duration, revolutions, fps, signal }),
        {
          running: `Recording ${kind} video…`,
          runningDetail:
            kind === "trajectory"
              ? `Frames ${first}–${last} · step ${step} · ${fps} FPS`
              : `${duration}s · ${revolutions} revolution${revolutions === 1 ? "" : "s"} · ${fps} FPS`,
          success: "Video download started",
          successDetail: `molvis-${kind}.webm`,
          error: "Video export failed",
        },
      );
    } finally {
      app.canvas.inert = inert;
      recording.current = null;
    }
  };

  return (
    <div aria-busy={exporting} className={styles.column}>
      <div className={styles.label2}>Camera Trajectory</div>
      <NumericSetting
        label="Camera trajectory duration in seconds"
        value={duration}
        min={1}
        max={60}
        step={1}
        disabled={exporting}
        onCommit={setDuration}
      />
      <NumericSetting
        label="Camera trajectory revolutions"
        value={revolutions}
        min={1}
        max={10}
        step={1}
        disabled={exporting}
        onCommit={setRevolutions}
      />
      <NumericSetting
        label="Camera trajectory export frames per second"
        value={fps}
        min={5}
        max={60}
        step={1}
        disabled={exporting}
        onCommit={setFps}
      />
      <div className={styles.row2}>
        <ToggleButton
          checked={previewing}
          className={styles.toggleButton}
          onClick={onPreviewToggle}
          disabled={exporting}
          appearance="subtle"
          size="small"
        >
          {previewing ? "Stop" : "Preview"}
        </ToggleButton>
        <Button
          className={styles.toggleButton}
          onClick={() => void onExport("turntable")}
          disabled={exporting || !videoAvailable}
          appearance="secondary"
          size="small"
        >
          Export turntable
        </Button>
      </div>
      {length > 1 && (
        <>
          <div className={styles.label2}>Trajectory frames (1–{length})</div>
          <div className={styles.range}>
            <NumericSetting
              label="First"
              value={first}
              disabled={exporting}
              onCommit={setFirst}
            />
            <NumericSetting
              label="Last"
              value={last}
              disabled={exporting}
              onCommit={setEnd}
            />
            <NumericSetting
              label="Step"
              value={step}
              disabled={exporting}
              onCommit={setStep}
            />
          </div>
          <Button
            onClick={() => void onExport("trajectory")}
            disabled={exporting || !videoAvailable}
            size="small"
          >
            Export trajectory
          </Button>
        </>
      )}
      {exporting && (
        <Button size="small" onClick={() => recording.current?.abort()}>
          Cancel recording
        </Button>
      )}
      {feedback ? (
        <ViewerOperationState {...feedback} />
      ) : previewing ? (
        <ViewerOperationState
          phase="running"
          message="Previewing camera path…"
        />
      ) : (
        !videoAvailable && (
          <ViewerOperationState
            phase="disabled"
            message="Video export unavailable"
            detail="This browser cannot record the molecular canvas as WebM."
          />
        )
      )}
    </div>
  );
};
