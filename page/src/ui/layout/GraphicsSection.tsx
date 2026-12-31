import { Field, Switch } from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { changeViewerSettings, renderScaleLimits } from "@/lib/viewer-settings";
import { NumericSetting } from "./NumericSetting";

interface GraphicsSectionProps {
  app: Molvis | null;
  sectionId?: string;
}

interface GraphicsState {
  fxaa: boolean;
  hardwareScaling: number;
}

export const GraphicsSection: React.FC<GraphicsSectionProps> = ({
  app,
  sectionId,
}) => {
  const { running } = usePipelineOperation();
  const [state, setState] = useState<GraphicsState | null>(null);

  useEffect(() => {
    if (!app) {
      setState(null);
      return;
    }
    const sync = () => {
      const gfx = app.settings.getGraphics();
      setState({
        fxaa: gfx.fxaa ?? true,
        hardwareScaling: gfx.hardwareScaling ?? 1.0,
      });
    };
    sync();
    app.events.on("graphics-change", sync);
    return () => app.events.off("graphics-change", sync);
  }, [app]);

  const patchGraphics = (partial: Partial<GraphicsState>) => {
    if (!app || running) return;
    changeViewerSettings(app.settings, { graphics: partial });
  };

  return (
    <section id={sectionId}>
      {!app || !state ? (
        <p>Viewer not ready.</p>
      ) : (
        <>
          <Field
            label="FXAA"
            hint="Smooth jagged edges with fast approximate anti-aliasing."
          >
            <Switch
              aria-label="Enable FXAA"
              disabled={running}
              checked={state.fxaa}
              onChange={(_, { checked: c }) => patchGraphics({ fxaa: c })}
            />
          </Field>
          <NumericSetting
            label="Render scale"
            hint="Adjust render resolution relative to the display."
            value={state.hardwareScaling}
            {...renderScaleLimits}
            disabled={running}
            step={0.1}
            onCommit={(v) => patchGraphics({ hardwareScaling: v })}
          />
        </>
      )}
    </section>
  );
};
