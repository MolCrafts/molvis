import {
  makeStyles,
  mergeClasses,
  Select,
  Slider,
  tokens,
} from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { playbackSpeeds } from "./playback-speed";
import { TrajectoryPlaybackControls } from "./TrajectoryPlaybackControls";
import { TimelinePlayback } from "./timeline-playback";

const useStyles = makeStyles({
  row: {
    position: "relative",
    display: "flex",
    minHeight: "2.5rem",
    width: "100%",
    boxSizing: "border-box",
    minWidth: "0px",
    alignItems: "center",
    gap: tokens.spacingHorizontalMNudge,
    paddingInline: tokens.spacingHorizontalMNudge,
    color: tokens.colorNeutralForeground1,
  },
  content: { minWidth: "0px", flex: "1" },
  slider: { width: "100%", minWidth: 0 },
  surface: {
    flexShrink: "0",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    paddingInline: tokens.spacingHorizontalSNudge,
    paddingBlock: tokens.spacingVerticalXXS,
  },
  content2: {
    textAlign: "right",
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1",
    fontVariantNumeric: "tabular-nums",
  },
  label: {
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  text: { color: tokens.colorNeutralForeground2 },
});

interface TrajectoryTimelineProps {
  app: Molvis | null;
  totalFrames?: number;
  /** When false, last-frame jumps to the last *indexed* frame. */
  indexComplete?: boolean;
  /**
   * Narrow layout: drop speed + first/last so the scrub keeps usable width.
   * Play + step remain.
   */
  compact?: boolean;
}

/**
 * Nominal frames per second at 1×. Kept low so structures stay readable;
 * use speed steps above 1× when scrubbing a long traj quickly.
 */
const BASE_FPS = 10;

function frameReadoutWidth(totalFrames: number): string {
  const digits = Math.max(1, String(Math.max(totalFrames, 1)).length);
  const ch = 2 * digits + 3;
  return `${Math.min(12, Math.max(5, ch))}ch`;
}

export const TrajectoryTimeline: React.FC<TrajectoryTimelineProps> = ({
  app,
  totalFrames = 1,
  indexComplete = true,
  compact = false,
}) => {
  const styles = useStyles();

  const [isPlaying, setIsPlaying] = useState(false);
  const [frame, setFrame] = useState(0);
  const [speed, setSpeed] = useState(1);
  const playback = useRef<TimelinePlayback | null>(null);

  useLayoutEffect(() => {
    if (!app) return;
    const timeline = new TimelinePlayback(app, setFrame, setIsPlaying);
    playback.current = timeline;
    return () => {
      timeline.dispose();
      playback.current = null;
    };
  }, [app]);

  // Indexing can extend the trajectory between ticks without restarting the clock.
  const tick = useEffectEvent((timeline: TimelinePlayback, elapsed: number) => {
    if (elapsed < 1000 / BASE_FPS / speed) return false;
    void timeline.advance(totalFrames);
    return true;
  });
  const canPlay = totalFrames > 1;
  useLayoutEffect(() => {
    const timeline = playback.current;
    if (!app || !timeline || !isPlaying) return;
    if (!canPlay) {
      timeline.setPlaying(false);
      return;
    }

    let lastTime: number | null = null;
    const animate = (time: number) => {
      if (lastTime === null || tick(timeline, time - lastTime)) lastTime = time;
      request = requestAnimationFrame(animate);
    };
    let request = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(request);
  }, [app, isPlaying, canPlay]);

  const goToFrame = (index: number) => {
    if (totalFrames <= 0) return;
    void playback.current?.goToFrame(
      Math.max(0, Math.min(index, totalFrames - 1)),
    );
  };

  const currentFrame = Math.max(0, Math.min(frame, totalFrames - 1));
  const displayFrame = totalFrames > 0 ? currentFrame + 1 : 0;

  return (
    <div className={styles.row}>
      <TrajectoryPlaybackControls
        compact={compact}
        isPlaying={!!app && isPlaying}
        disabled={!app || !canPlay}
        speed={speed}
        onFirstFrame={() => goToFrame(0)}
        onPreviousFrame={() => goToFrame(currentFrame - 1)}
        onTogglePlayback={() => playback.current?.setPlaying(!isPlaying)}
        onNextFrame={() => goToFrame(currentFrame + 1)}
        onLastFrame={() => goToFrame(totalFrames - 1)}
        lastFrameLabel={indexComplete ? "Last frame" : "Last indexed frame"}
      />
      <div className={styles.content}>
        <Slider
          aria-label="Trajectory frame"
          min={0}
          className={styles.slider}
          value={currentFrame}
          max={Math.max(0, totalFrames - 1)}
          disabled={!app || !canPlay}
          onChange={(_, data) => goToFrame(data.value)}
        />
      </div>

      <div
        className={mergeClasses(styles.surface, styles.content2)}
        style={{ width: frameReadoutWidth(totalFrames) }}
        title={`Frame ${displayFrame} of ${totalFrames}${indexComplete ? "" : " (indexing)"}`}
        aria-live="off"
      >
        <span className={styles.label}>{displayFrame}</span>
        <span className={styles.text}>
          / {totalFrames}
          {indexComplete ? "" : "…"}
        </span>
      </div>

      <Select
        appearance="underline"
        size="small"
        aria-label="Playback speed"
        value={String(speed)}
        onChange={(_, data) => setSpeed(Number(data.value))}
      >
        {playbackSpeeds.map((rate) => (
          <option key={rate} value={rate}>
            {rate}×
          </option>
        ))}
      </Select>
    </div>
  );
};
