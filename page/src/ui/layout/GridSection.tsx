import { Field, Switch } from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { changeViewerSettings, gridLimits } from "@/lib/viewer-settings";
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
  const { running } = usePipelineOperation();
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

  const patch = (grid: Partial<GridState>) => {
    if (!app || running) return;
    changeViewerSettings(app.settings, { grid });
    setState((prev) => (prev ? { ...prev, ...grid } : prev));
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
              disabled={running}
              checked={state.enabled}
              onChange={(_, { checked }) => patch({ enabled: checked })}
            />
          </Field>
          {state.enabled ? (
            <>
              <NumericSetting
                label="Grid opacity"
                hint="Set grid transparency."
                value={state.opacity}
                {...gridLimits.opacity}
                disabled={running}
                step={0.1}
                onCommit={(opacity) => patch({ opacity })}
              />
              <NumericSetting
                label="Grid size"
                hint="Set the grid's world-space size."
                value={state.size}
                {...gridLimits.size}
                disabled={running}
                step={10}
                onCommit={(size) => patch({ size })}
              />
            </>
          ) : null}
        </>
      )}
    </section>
  );
};
