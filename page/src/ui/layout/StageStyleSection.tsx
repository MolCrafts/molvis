import { Field, Input, Select } from "@fluentui/react-components";

import {
  type CategoricalThemeId,
  ELEMENT_PALETTES,
  type ElementColors,
  type ElementColorsPatch,
  type ElementPaletteId,
  type Molvis,
  REPRESENTATIONS,
  type RepresentationId,
  VISUAL_PRESETS,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { ElementColorRows } from "./ElementColorRows";
import { BG_PRESETS } from "./scene-backgrounds";

const ELEMENT_PALETTE_LABELS: Record<ElementPaletteId, string> = {
  ovito: "OVITO",
  cpk: "CPK",
  vivid: "Vivid",
  vesta: "VESTA",
};

interface StageStyleSectionProps {
  app: Molvis | null;
  sectionId?: string;
}

/**
 * Stage rendering style: geometry, complete presets, palette and background.
 */
export const StageStyleSection: React.FC<StageStyleSectionProps> = ({
  app,
  sectionId,
}) => {
  const { run, running } = usePipelineOperation();
  const [reprId, setReprId] = useState<RepresentationId>(
    () => app?.styleManager.getRepresentation().id ?? "ball-and-stick",
  );
  const [molTheme, setMolTheme] = useState<CategoricalThemeId>(
    () => app?.getCategoricalTheme?.() ?? "tab10",
  );
  const [elementPalette, setElementPalette] = useState<ElementPaletteId>(
    () => app?.getElementPalette?.() ?? "ovito",
  );
  const [elementColors, setElementColors] = useState<ElementColors>(
    () => app?.getElementColors?.() ?? {},
  );
  const [bg, setBg] = useState<string | null>(null);

  useEffect(() => {
    if (!app) {
      setBg(null);
      return;
    }
    const current = app.styleManager.getRepresentation();
    setReprId(current.id);
    setMolTheme(app.getCategoricalTheme?.() ?? "tab10");
    setElementPalette(app.getElementPalette?.() ?? "ovito");
    setElementColors(app.getElementColors?.() ?? {});
    setBg(app.getBackgroundColor().slice(0, 7));

    const onRepr = (repr: (typeof REPRESENTATIONS)[number]) => {
      setReprId(repr.id);
    };
    const onColor = () => {
      setMolTheme(app.getCategoricalTheme());
      setElementPalette(app.getElementPalette());
      setElementColors(app.getElementColors());
    };
    const onBackground = (value: string) => setBg(value.slice(0, 7));
    app.events.on("representation-change", onRepr);
    app.events.on("coloring-change", onColor);
    app.events.on("background-change", onBackground);
    return () => {
      app.events.off("representation-change", onRepr);
      app.events.off("coloring-change", onColor);
      app.events.off("background-change", onBackground);
    };
  }, [app]);

  const onElementColors = (patch: ElementColorsPatch) => {
    if (!app) return;
    void run(() => app.setElementColors(patch), {
      running: "Applying element color…",
      success: "Element color applied",
      error: "Could not apply element color",
    });
  };

  const onBg = (hex: string) => {
    if (!app) return;
    app.setBackgroundColor(hex);
    setBg(hex);
  };

  return (
    <section id={sectionId}>
      {!app ? (
        <p>Viewer not ready.</p>
      ) : (
        <fieldset disabled={running} aria-busy={running}>
          <Field label="Representation">
            <Select
              appearance="underline"
              value={reprId}
              onChange={(_, { value }) => {
                const style = REPRESENTATIONS.find((item) => item.id === value);
                if (style)
                  void run(() => app.setRepresentation(style.id), {
                    running: "Updating representation…",
                    success: style.name,
                    error: "Could not update representation",
                  });
              }}
            >
              {REPRESENTATIONS.map((style) => (
                <option key={style.id} value={style.id}>
                  {style.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Visual preset"
            hint="Apply geometry, materials, outlines and bond coloring together."
          >
            <Select
              appearance="underline"
              value=""
              onChange={(_, { value }) => {
                const preset = VISUAL_PRESETS.find((p) => p.id === value);
                if (preset)
                  void run(() => app.applyVisualPreset(preset.id), {
                    running: "Applying visual preset…",
                    success: "Visual preset applied",
                    error: "Could not apply visual preset",
                  });
              }}
            >
              <option value="" disabled>
                Choose a preset
              </option>
              {VISUAL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Element colors">
            <Select
              appearance="underline"
              value={elementPalette}
              onChange={(_, { value }) => {
                const id = ELEMENT_PALETTES.find((p) => p === value);
                if (id)
                  void run(() => app.setElementPalette(id), {
                    running: "Applying element colors…",
                    success: "Element colors applied",
                    error: "Could not apply element colors",
                  });
              }}
            >
              {ELEMENT_PALETTES.map((id) => (
                <option key={id} value={id}>
                  {ELEMENT_PALETTE_LABELS[id]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Element color overrides"
            hint="Recolor single elements on top of the palette; their polyhedra follow."
          >
            <ElementColorRows
              app={app}
              overrides={elementColors}
              onChange={onElementColors}
            />
          </Field>
          <Field label="Categorical color theme">
            <Select
              appearance="underline"
              value={molTheme}
              onChange={(_, { value }) => {
                if (value === "tab10" || value === "ovito")
                  void run(
                    () => {
                      app.setCategoricalTheme(value);
                      setMolTheme(value);
                    },
                    {
                      running: "Applying color theme…",
                      success: "Color theme applied",
                      error: "Could not apply color theme",
                    },
                  );
              }}
            >
              <option>tab10</option>
              <option>ovito</option>
            </Select>
          </Field>
          {bg && (
            <>
              <Field label="Scene background">
                <Select
                  appearance="underline"
                  value={BG_PRESETS.some((p) => p.value === bg) ? bg : "custom"}
                  onChange={(_, { value }) => onBg(value)}
                >
                  {BG_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                  <option value="custom" disabled>
                    Custom
                  </option>
                </Select>
              </Field>
              <Field label="Custom background">
                <Input
                  appearance="underline"
                  input={{ type: "color" }}
                  value={bg}
                  onChange={(_, { value }) => onBg(value)}
                />
              </Field>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
};
