import { Field, Switch } from "@fluentui/react-components";

import type {
  EffectsSettings,
  LightingSettings,
  Molvis,
} from "@molcrafts/molvis-stage";
import { useEffect, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { NumericSetting } from "./NumericSetting";

export function LightingEffectsSection({
  app,
  sectionId,
}: {
  app: Molvis | null;
  sectionId?: string;
}) {
  const { run, running } = usePipelineOperation();
  const [state, setState] = useState<{
    lighting: LightingSettings;
    effects: EffectsSettings;
  } | null>(null);
  useEffect(() => {
    if (!app) {
      setState(null);
      return;
    }
    const sync = () =>
      setState({
        lighting: app.settings.getLighting(),
        effects: app.settings.getEffects(),
      });
    sync();
    app.events.on("lighting-change", sync);
    app.events.on("effects-change", sync);
    return () => {
      app.events.off("lighting-change", sync);
      app.events.off("effects-change", sync);
    };
  }, [app]);
  const update = (task: () => void) => {
    void run(task, {
      running: "Updating scene lighting and effects…",
      success: "Scene updated",
      error: "Could not update scene",
    });
  };
  return (
    <section id={sectionId}>
      {!app || !state ? (
        <p>Viewer not ready.</p>
      ) : (
        <fieldset disabled={running}>
          <legend>Scene lighting and effects</legend>
          {(["ambient", "diffuse"] as const).map((key) => (
            <NumericSetting
              key={key}
              label={key === "ambient" ? "Ambient light" : "Direct light"}
              value={state.lighting[key]}
              min={0}
              step={0.05}
              onCommit={(value) =>
                update(() => app.settings.setLighting({ [key]: value }))
              }
            />
          ))}
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <NumericSetting
              key={axis}
              label={`Light direction ${axis}`}
              value={state.lighting.lightDir[i]}
              step={0.1}
              onCommit={(value) => {
                const lightDir = [...state.lighting.lightDir] as [
                  number,
                  number,
                  number,
                ];
                lightDir[i] = value;
                update(() => app.settings.setLighting({ lightDir }));
              }}
            />
          ))}
          <Field label="Outlines">
            <Switch
              aria-label="Outlines"
              checked={state.effects.outlineEnabled}
              onChange={(_, { checked: outlineEnabled }) =>
                update(() => app.settings.setEffects({ outlineEnabled }))
              }
            />
          </Field>
          {state.effects.outlineEnabled &&
            (["atomOutline", "bondOutline"] as const).map((key) => (
              <NumericSetting
                key={key}
                label={
                  key === "atomOutline"
                    ? "Atom outline width"
                    : "Bond outline width"
                }
                hint="Width as a fraction of the sphere or cylinder radius."
                value={state.effects[key]}
                min={0}
                step={0.01}
                onCommit={(value) =>
                  update(() => app.settings.setEffects({ [key]: value }))
                }
              />
            ))}
          <Field
            label="Ambient occlusion"
            hint="Darkens crevices and contacts between atoms; refines while the view is still."
          >
            <Switch
              aria-label="Ambient occlusion"
              checked={state.effects.ssao}
              onChange={(_, { checked: ssao }) =>
                update(() => app.settings.setEffects({ ssao }))
              }
            />
          </Field>
          <Field
            label="Soft shadows"
            hint="Atoms and bonds shadow each other from the key light; edges soften while the view is still."
          >
            <Switch
              aria-label="Soft shadows"
              checked={state.effects.shadows}
              onChange={(_, { checked: shadows }) =>
                update(() => app.settings.setEffects({ shadows }))
              }
            />
          </Field>
          <Field
            label="Depth of field"
            hint="Blur content away from the orbit target."
          >
            <Switch
              aria-label="Depth of field"
              checked={state.effects.dof}
              onChange={(_, { checked: dof }) =>
                update(() => app.settings.setEffects({ dof }))
              }
            />
          </Field>
        </fieldset>
      )}
    </section>
  );
}
