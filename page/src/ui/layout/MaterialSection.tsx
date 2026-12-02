import { Field, Select } from "@fluentui/react-components";

import {
  MATERIAL_PRESETS,
  type MaterialInput,
  type MaterialStyle,
  type MaterialTarget,
  type Molvis,
} from "@molcrafts/molvis-stage";
import { useEffect, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { NumericSetting } from "./NumericSetting";

function SurfaceControl({
  target,
  value,
  disabled,
  update,
}: {
  target: MaterialTarget;
  value: MaterialStyle;
  disabled: boolean;
  update: (input: MaterialInput) => void;
}) {
  const selected =
    Object.entries(MATERIAL_PRESETS).find(
      ([, preset]) =>
        preset.shading === value.shading &&
        preset.specular === value.specular &&
        preset.specularPower === value.specularPower,
    )?.[0] ?? "custom";
  const label = target === "atom" ? "Atoms" : "Bonds";
  return (
    <fieldset disabled={disabled}>
      <legend>{label}</legend>
      <Field label="Material">
        <Select
          appearance="underline"
          value={selected}
          onChange={(_, { value: id }) => {
            if (Object.hasOwn(MATERIAL_PRESETS, id))
              update({ preset: id as keyof typeof MATERIAL_PRESETS });
          }}
        >
          {Object.keys(MATERIAL_PRESETS).map((id) => (
            <option key={id} value={id}>
              {id === "unlit"
                ? "Unlit"
                : id.charAt(0).toUpperCase() + id.slice(1)}
            </option>
          ))}
          {selected === "custom" && (
            <option value="custom" disabled>
              Custom
            </option>
          )}
        </Select>
      </Field>
      {value.shading === "lit" && (
        <>
          <NumericSetting
            label={`${label} highlight strength`}
            value={value.specular}
            min={0}
            step={0.05}
            onCommit={(specular) => update({ ...value, specular })}
          />
          <NumericSetting
            label={`${label} highlight sharpness`}
            hint="Higher values produce a smaller, sharper highlight."
            value={value.specularPower}
            min={0}
            step={1}
            onCommit={(specularPower) => update({ ...value, specularPower })}
          />
        </>
      )}
    </fieldset>
  );
}

export function MaterialSection({
  app,
  sectionId,
}: {
  app: Molvis | null;
  sectionId?: string;
}) {
  const { run, running } = usePipelineOperation();
  const [state, setState] = useState<{
    atom: MaterialStyle;
    bond: MaterialStyle;
  } | null>(null);
  useEffect(() => {
    if (!app) {
      setState(null);
      return;
    }
    const sync = () =>
      setState({
        atom: app.styleManager.getMaterial("atom"),
        bond: app.styleManager.getMaterial("bond"),
      });
    sync();
    app.events.on("material-change", sync);
    return () => app.events.off("material-change", sync);
  }, [app]);
  return (
    <section id={sectionId}>
      {!app || !state ? (
        <p>Viewer not ready.</p>
      ) : (
        <div>
          {(["atom", "bond"] as const).map((target) => (
            <SurfaceControl
              key={target}
              target={target}
              value={state[target]}
              disabled={running}
              update={(input) => {
                void run(() => app.setMaterial(target, input), {
                  running: "Updating material…",
                  success: "Material updated",
                  error: "Could not update material",
                });
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
