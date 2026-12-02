import {
  Button,
  makeStyles,
  shorthands,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import {
  type ViewerOperationPhase,
  ViewerOperationState,
} from "@/components/viewer/ViewerOperationState";
import { NumericSetting } from "@/ui/layout/NumericSetting";

import { canEncodeVideo, recordTurntableVideo } from "./gif-encode";

const useStyles = makeStyles({
  column: {
    position: "absolute",
    top: "3.25rem",
    left: "8px",
    zIndex: "20",
    display: "flex",
    width: "min(14rem, calc(100% - 2rem))",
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
  toggleButton: { flex: "1" },
});

interface CameraTrajectoryOverlayProps {
  app: Molvis | null;
}

interface ExportFeedback {
  phase: Extract<ViewerOperationPhase, "running" | "success" | "error">;
  message: string;
  detail?: string;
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
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState<ExportFeedback | null>(null);

  // Stop any running preview when the panel unmounts (i.e. on leaving
  // fullscreen), so the animation camera never lingers as the active view.
  useEffect(() => {
    return () => {
      app?.world.cameraAnimator.stop();
    };
  }, [app]);

  const onPreviewToggle = useCallback(() => {
    if (!app) return;
    const animator = app.world.cameraAnimator;
    if (previewing) {
      animator.stop();
      setPreviewing(false);
      setFeedback(null);
      return;
    }
    setFeedback(null);
    animator.play(animator.buildTurntable({ duration, revolutions }));
    setPreviewing(true);
  }, [app, previewing, duration, revolutions]);

  const onExport = useCallback(async () => {
    if (!app || exporting) return;
    // Recording drives its own play/stop; stop any manual preview first.
    if (previewing) {
      app.world.cameraAnimator.stop();
      setPreviewing(false);
    }
    setExporting(true);
    setFeedback({
      phase: "running",
      message: "Recording turntable video…",
      detail: `${duration}s · ${revolutions} revolution${revolutions === 1 ? "" : "s"} · ${fps} FPS`,
    });
    try {
      await recordTurntableVideo(app, { duration, revolutions, fps });
      setFeedback({
        phase: "success",
        message: "Video download started",
        detail: "molvis-turntable.webm",
      });
    } catch (error) {
      setFeedback({
        phase: "error",
        message: "Video export failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setExporting(false);
    }
  }, [app, exporting, previewing, duration, fps, revolutions]);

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

  const videoAvailable = canEncodeVideo();

  return (
    <div aria-busy={exporting} className={styles.column}>
      <div className={styles.label2}>Camera Trajectory</div>
      <NumericSetting
        label="Camera trajectory duration in seconds"
        value={duration}
        min={1}
        max={60}
        step={1}
        onCommit={setDuration}
      />
      <NumericSetting
        label="Camera trajectory revolutions"
        value={revolutions}
        min={1}
        max={10}
        step={1}
        onCommit={setRevolutions}
      />
      <NumericSetting
        label="Camera trajectory export frames per second"
        value={fps}
        min={5}
        max={60}
        step={1}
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
          onClick={onExport}
          disabled={exporting || !videoAvailable}
          aria-busy={exporting}
          appearance="secondary"
          size="small"
        >
          {exporting
            ? "Exporting…"
            : feedback?.phase === "error"
              ? "Retry"
              : "Export"}
        </Button>
      </div>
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
            detail="This browser cannot record the molecular canvas."
          />
        )
      )}
    </div>
  );
};
