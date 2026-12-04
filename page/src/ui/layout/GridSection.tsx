import { Field, Switch } from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { NumericSetting } from "./NumericSetting";

interface GridSectionProps {
  app: Molvis | null;
  sectionId?: string;
}

interface GridState {
  enabled: boolean;
  opacity: number;
  size: number;
}

export const GridSection: React.FC<GridSectionProps> = ({ app, sectionId }) => {
  const [state, setState] = useState<GridState | null>(null);

  useEffect(() => {
    if (!app) {
      setState(null);
      return;
    }
    const grid = app.settings.getGrid();
    setState({
      enabled: grid.enabled ?? false,
      opacity: grid.opacity ?? 0.3,
      size: grid.size ?? 100,
    });
  }, [app]);

  const onEnabled = (c: boolean) => {
    if (!app) return;
    setState((prev) => (prev ? { ...prev, enabled: c } : prev));
    app.settings.setGrid({ ...app.settings.getGrid(), enabled: c });
  };

  const onOpacity = (v: number) => {
    if (!app) return;
    setState((prev) => (prev ? { ...prev, opacity: v } : prev));
    app.settings.setGrid({ ...app.settings.getGrid(), opacity: v });
  };

  const onSize = (v: number) => {
    if (!app) return;
    setState((prev) => (prev ? { ...prev, size: v } : prev));
    app.settings.setGrid({ ...app.settings.getGrid(), size: v });
  };

  return (
    <section id={sectionId}>
      {!app || !state ? (
        <p>Viewer not ready.</p>
      ) : (
        <>
          <Field label="Show" hint="Show or hide the scene grid.">
            <Switch
              aria-label="Show grid"
              checked={state.enabled}
              onChange={(_, { checked }) => onEnabled(checked)}
            />
          </Field>
          {state.enabled ? (
            <>
              <NumericSetting
                label="Grid opacity"
                hint="Set grid transparency."
                value={state.opacity}
                min={0}
                max={1}
                step={0.1}
                onCommit={onOpacity}
              />
              <NumericSetting
                label="Grid size"
                hint="Set the grid's world-space size."
                value={state.size}
                min={10}
                max={500}
                step={10}
                onCommit={onSize}
              />
            </>
          ) : null}
        </>
      )}
    </section>
  );
};
