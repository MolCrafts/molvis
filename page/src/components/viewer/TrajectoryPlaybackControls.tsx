import {
  makeStyles,
  Toolbar,
  ToolbarButton,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  NextFrameRegular,
  NextRegular,
  PauseRegular,
  PlayRegular,
  PreviousFrameRegular,
  PreviousRegular,
} from "@fluentui/react-icons";

const useStyles = makeStyles({
  announcement: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
  },
  transport: {
    flexShrink: 0,
    gap: tokens.spacingHorizontalXXS,
    gridColumn: "1 / -1",
    justifySelf: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    maxWidth: "100%",
    boxSizing: "border-box",
  },
});
interface PlaybackProps {
  compact: boolean;
  isPlaying: boolean;
  disabled?: boolean;
  speed: number;
  onFirstFrame: () => void;
  onPreviousFrame: () => void;
  onTogglePlayback: () => void;
  onNextFrame: () => void;
  onLastFrame: () => void;
  lastFrameLabel?: string;
}

export function TrajectoryPlaybackControls({
  compact,
  isPlaying,
  speed,
  disabled,

  onFirstFrame,
  onPreviousFrame,
  onTogglePlayback,
  onNextFrame,
  onLastFrame,
  lastFrameLabel,
}: PlaybackProps) {
  const styles = useStyles();
  return (
    <Toolbar
      size="small"
      aria-label="Trajectory playback"
      className={styles.transport}
    >
      {!compact && (
        <Tooltip content="First frame" relationship="label">
          <ToolbarButton
            icon={<PreviousRegular />}
            disabled={disabled}
            onClick={onFirstFrame}
          />
        </Tooltip>
      )}
      <Tooltip content="Previous frame" relationship="label">
        <ToolbarButton
          icon={<PreviousFrameRegular />}
          disabled={disabled}
          onClick={onPreviousFrame}
        />
      </Tooltip>
      <Tooltip
        content={isPlaying ? "Pause trajectory" : "Play trajectory"}
        relationship="label"
      >
        <ToolbarButton
          icon={isPlaying ? <PauseRegular /> : <PlayRegular />}
          disabled={disabled && !isPlaying}
          onClick={onTogglePlayback}
        />
      </Tooltip>
      <Tooltip content="Next frame" relationship="label">
        <ToolbarButton
          icon={<NextFrameRegular />}
          disabled={disabled}
          onClick={onNextFrame}
        />
      </Tooltip>
      {!compact && (
        <Tooltip content={lastFrameLabel ?? "Last frame"} relationship="label">
          <ToolbarButton
            icon={<NextRegular />}
            disabled={disabled}
            onClick={onLastFrame}
          />
        </Tooltip>
      )}
      <span className={styles.announcement} role="status">
        {isPlaying ? "Playing" : "Paused"} at {speed}×
      </span>
    </Toolbar>
  );
}
