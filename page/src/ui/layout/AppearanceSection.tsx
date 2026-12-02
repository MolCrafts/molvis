import {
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
import { useTheme } from "@/hooks/useTheme";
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
 * Page chrome only (light / dark). Scene background and molecular palette
 * live under Settings → Style (stage).
 */
export const AppearanceSection: React.FC<AppearanceSectionProps> = ({
  app,
  sectionId,
}) => {
  const styles = useStyles();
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
          disabled={!app}
          onChange={(_, { checked }) => {
            setShowFps(checked);
            app?.settings.setShowFps(checked);
          }}
        />
      </div>
    </section>
  );
};
