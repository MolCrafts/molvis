import {
  Button,
  Field,
  makeStyles,
  Radio,
  RadioGroup,
  Switch,
  tokens,
} from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { useTheme } from "@/hooks/useTheme";
import {
  changeViewerSettings,
  resetViewerSettings,
} from "@/lib/viewer-settings";
import { themeChoices } from "./ThemeToggle";

const useStyles = makeStyles({
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalM,
    width: "min(100%,26rem)",
  },
});

interface AppearanceSectionProps {
  app: Molvis | null;
  sectionId?: string;
}

/**
 * Theme, frame rate display and viewer preferences. Scene background and
 * molecular palette live under Settings → Style.
 */
export const AppearanceSection: React.FC<AppearanceSectionProps> = ({
  app,
  sectionId,
}) => {
  const styles = useStyles();
  const { run, running } = usePipelineOperation();
  const { preference, setTheme } = useTheme();
  const [showFps, setShowFps] = useState(false);

  useEffect(() => {
    if (!app) return;
    const syncShowFps = (show: boolean) => setShowFps(show);
    setShowFps(app.settings.getShowFps());
    app.events.on("show-fps-change", syncShowFps);
    return () => app.events.off("show-fps-change", syncShowFps);
  }, [app]);

  return (
    <section id={sectionId}>
      <Field label="Theme">
        <RadioGroup
          layout="horizontal"
          value={preference}
          onChange={(_, { value }) => {
            const choice = themeChoices.find((item) => item.value === value);
            if (choice) setTheme(choice.value);
          }}
        >
          {themeChoices.map((choice) => (
            <Radio key={choice.value} {...choice} />
          ))}
        </RadioGroup>
      </Field>
      <div className={styles.row}>
        <span>Show frame rate</span>
        <Switch
          aria-label="Show frame rate"
          checked={showFps}
          disabled={!app || running}
          onChange={(_, { checked }) => {
            if (app && !running)
              changeViewerSettings(app.settings, { showFps: checked });
          }}
        />
      </div>
      <Field hint="Reset frame rate display, camera, grid, graphics, lighting and effects.">
        <Button
          disabled={!app || running}
          onClick={() => {
            if (!app) return;
            void run(() => resetViewerSettings(app.settings), {
              running: "Restoring viewer defaults…",
              success: "Viewer defaults restored",
              error: "Could not restore viewer defaults",
            });
          }}
        >
          Restore viewer defaults
        </Button>
      </Field>
    </section>
  );
};
