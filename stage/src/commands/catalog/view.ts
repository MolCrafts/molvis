import type { MolvisApp } from "../../app";
import { listCategoricalThemes } from "../../artist/categorical_theme";
import {
  listElementPalettes,
  parseElementColorsPatch,
} from "../../artist/element_palette";
import type { LabelConfig } from "../../artist/label_renderer";
import { Material, type MaterialTarget } from "../../artist/material";
import {
  findRepresentation,
  listRepresentations,
} from "../../artist/representation";
import {
  findVisualPreset,
  VISUAL_PRESETS,
  type VisualPresetId,
} from "../../artist/visual_preset";
import { ALL_MODE_TYPES } from "../../mode/mode_type";
import { AtomColorModifier } from "../../modifiers/AtomColorModifier";
import {
  ParamError,
  type ParamSpec,
  type ParamValues,
} from "../../pipeline/param_schema";
import { SetAtomLabelsCommand } from "../atom_labels";
import { SetMaterialCommand } from "../material";
import type { CommandSpec } from "../registry";
import {
  SetVisualStyleCommand,
  type VisualStyleChange,
} from "../representation";

const MATERIAL_TARGETS: readonly MaterialTarget[] = ["atom", "bond"];
const STYLE_IDS = VISUAL_PRESETS.map((preset) => preset.id);

/**
 * `run()`, with the domain check it fails reported as a caller fault on
 * `field` — the stage validates these values itself, beyond the schema.
 */
function checked<T>(field: string, run: () => T, suffix = ""): T {
  try {
    return run();
  } catch (error) {
    throw new ParamError([`${field}: ${(error as Error).message}${suffix}`]);
  }
}

/**
 * `value` when it names an entry of a registry read now — plugins add and
 * remove entries at run time, so these params are strings checked here
 * rather than enums frozen when the command was defined.
 */
function registeredId(
  field: string,
  value: unknown,
  registered: readonly { readonly id: string }[],
): string {
  if (!registered.some((entry) => entry.id === value)) {
    const ids = registered.map((entry) => entry.id).join(", ");
    throw new ParamError([
      `${field}: must be one of ${ids}; got ${JSON.stringify(value)}`,
    ]);
  }
  return value as string;
}

function radiusLayer(label: string): ParamSpec {
  return {
    kind: "record",
    label,
    fields: {
      radius: {
        kind: "number",
        label: "Radius scale",
        description: "Radius scale for this layer; null keeps it",
        default: null,
        nullable: true,
        min: 0,
      },
    },
  };
}

/**
 * The visual preset look (geometry, shading, bond colours, outline) and the
 * radius tweaks layered over it, applied as one visual-style command — one
 * full rebuild, never a second redraw.
 */
async function applyGlobalStyle(app: MolvisApp, p: ParamValues): Promise<void> {
  const style = p.style as string | null;
  if (style !== null && !STYLE_IDS.includes(style as VisualPresetId)) {
    throw new ParamError([
      `style: must be one of ${STYLE_IDS.join(", ")} or null, got ${JSON.stringify(style)}`,
    ]);
  }
  if (p.outline !== null && typeof p.outline !== "boolean") {
    throw new ParamError([
      `outline: must be true, false or null, got ${JSON.stringify(p.outline)}`,
    ]);
  }
  const preset =
    style === null ? undefined : findVisualPreset(style as VisualPresetId);
  let representation =
    preset?.representation ?? app.styleManager.getRepresentation();
  let geometryTouched = preset !== undefined;
  for (const [key, field] of [
    ["atoms", "atomRadiusScale"],
    ["bonds", "bondRadiusScale"],
  ] as const) {
    const radius = (p[key] as { radius: number | null }).radius;
    if (radius === null) continue;
    representation = { ...representation, [field]: radius };
    geometryTouched = true;
  }
  const change: VisualStyleChange = {};
  if (geometryTouched) change.representation = representation;
  if (preset) {
    change.materials = {
      atom: {
        ...app.styleManager.getMaterial("atom"),
        shading: preset.atomMaterial.shading,
      },
      bond: {
        ...app.styleManager.getMaterial("bond"),
        shading: preset.bondMaterial.shading,
      },
    };
    change.bondColorMode = preset.bondColorMode;
    change.outline = preset.outline;
  }
  if (p.outline !== null) {
    change.outline = {
      ...change.outline,
      outlineEnabled: p.outline as boolean,
    };
  }
  await app.commandManager.execute(new SetVisualStyleCommand(app, change));
}

export const VIEW_COMMANDS: readonly CommandSpec[] = [
  {
    name: "view.set_style",
    title: "Set style",
    description:
      "Apply a visual preset with optional radius and outline tweaks in one rebuild",
    params: {
      style: {
        kind: "string",
        label: "Style",
        description: `Visual preset: ${STYLE_IDS.join(", ")}; null keeps the current look`,
        default: null,
        nullable: true,
      },
      outline: {
        kind: "json",
        label: "Outline",
        description: "Draw the 2-D outline; null keeps the current setting",
        default: null,
        format: "boolean | null",
      },
      atoms: radiusLayer("Atoms"),
      bonds: radiusLayer("Bonds"),
    },
    run: async (app, p) => {
      await applyGlobalStyle(app, p);
      return { success: true };
    },
  },
  {
    name: "view.set_representation",
    title: "Set representation",
    description:
      "Change geometry while keeping materials, colours and scene effects",
    params: {
      representation: {
        kind: "string",
        label: "Representation",
        description:
          "A registered representation id: ball-and-stick, ball-and-tube, tube, metal-tube, wireframe, bubble, spacefill, skeletal, graph, or a plugin's",
        default: "ball-and-stick",
        required: true,
      },
    },
    run: async (app, p) => {
      const representation = findRepresentation(
        registeredId("representation", p.representation, listRepresentations()),
      );
      await app.commandManager.execute(
        new SetVisualStyleCommand(app, { representation }),
      );
      return { success: true, representation };
    },
  },
  {
    name: "view.set_material",
    title: "Set material",
    description:
      "Set the atom or bond surface from a preset and/or explicit fields (all three without a preset)",
    params: {
      target: {
        kind: "enum",
        label: "Target",
        options: MATERIAL_TARGETS,
        default: MATERIAL_TARGETS[0],
        required: true,
      },
      preset: {
        kind: "string",
        label: "Preset",
        description: "matte, glossy, illustrative or unlit; null for none",
        default: null,
        nullable: true,
      },
      shading: {
        kind: "string",
        label: "Shading",
        description: "lit, illustrative or flat; null keeps the preset's",
        default: null,
        nullable: true,
      },
      specular: {
        kind: "number",
        label: "Specular",
        default: null,
        nullable: true,
        min: 0,
      },
      specularPower: {
        kind: "number",
        label: "Specular power",
        default: null,
        nullable: true,
        min: 0,
      },
    },
    run: async (app, p) => {
      const { target, ...fields } = p;
      const input = Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value !== null),
      );
      const material = checked("material", () => new Material(input));
      const command = new SetMaterialCommand(
        app,
        target as MaterialTarget,
        material,
      );
      return {
        success: true,
        target,
        material: await app.commandManager.execute(command),
      };
    },
  },
  {
    name: "view.color_atoms",
    title: "Color atoms",
    description:
      "Give atoms an explicit colour, or hand them back to the pipeline's colour with null",
    params: {
      indices: {
        kind: "list",
        label: "Atoms",
        description: "Row indices into the drawn frame's atoms block",
        default: [],
        required: true,
        item: {
          kind: "number",
          label: "Index",
          default: 0,
          integer: true,
          min: 0,
        },
      },
      color: {
        kind: "color",
        label: "Colour",
        description: "#RRGGBB, or null to drop the explicit colour",
        default: null,
        nullable: true,
        required: true,
      },
      reset: {
        kind: "boolean",
        label: "Reset",
        description: "Forget every earlier assignment first",
        default: false,
      },
    },
    run: async (app, p) => {
      const pipeline = app.modifierPipeline;
      const existing = [...pipeline.modifiers()].find(
        (m): m is AtomColorModifier => m instanceof AtomColorModifier,
      );
      const mod = existing ?? new AtomColorModifier();
      mod.assign(p.indices as number[], p.color as string | null, {
        reset: p.reset as boolean,
      });
      if (!existing) pipeline.addModifier(mod);
      // Colors are buffer data: a position-only pass would leave them stale.
      await app.applyPipeline({ fullRebuild: true });
      return { id: mod.id, colored: mod.size };
    },
  },
  {
    name: "view.set_theme",
    title: "Set theme",
    description:
      "Pick the categorical palette for types and clusters; the background is untouched",
    params: {
      theme: {
        kind: "string",
        label: "Theme",
        description:
          "A registered categorical theme id: tab10, ovito, or a plugin's",
        default: "tab10",
        required: true,
      },
    },
    run: async (app, p) => {
      const theme = registeredId("theme", p.theme, listCategoricalThemes());
      // Palette only — never couple theme to clearColor.
      app.styleManager.setCategoricalTheme(theme);
      app.events.emit("coloring-change", undefined);
      // Canvas truth is SceneIndex (edit-pool place/draw + pipeline HEAD).
      // Pipeline rebuild alone only recolors DS-sourced atoms and misses
      // `scene.draw_frame` stamps — recolor impostor buffers from the theme.
      app.artist.recolorFromTheme();
      // When HEAD has structure, also re-run the pipeline so Draw modifiers
      // stay consistent with the new theme.
      const frame = app.frame;
      const nAtoms = frame?.has("atoms") ? frame.get("atoms").nRows : 0;
      if (nAtoms > 0) {
        await app.applyPipeline({ fullRebuild: true, changeKind: "full" });
      }
      app.world.renderOnce();
      return { success: true, theme };
    },
  },
  {
    name: "view.set_element_palette",
    title: "Set element palette",
    description:
      "Pick the element colour table atoms and their polyhedra are drawn in",
    params: {
      palette: {
        kind: "string",
        label: "Palette",
        description:
          "A registered element palette id: ovito, cpk, vivid, vesta, or a plugin's",
        default: "ovito",
        required: true,
      },
    },
    run: async (app, p) => {
      const palette = registeredId("palette", p.palette, listElementPalettes());
      await app.setElementPalette(palette);
      app.world.renderOnce();
      return { success: true, palette };
    },
  },
  {
    name: "view.set_element_colors",
    title: "Set element colours",
    description:
      "Override single element colours over the palette; answers with every override in force",
    params: {
      colors: {
        kind: "json",
        label: "Colours",
        description:
          "Element symbol to #rrggbb, or null to drop that element's override",
        default: {},
        format: "Record<element, #rrggbb | null>",
        required: true,
      },
      replace: {
        kind: "boolean",
        label: "Replace",
        description: "Drop every override not named in colors",
        default: false,
      },
    },
    run: async (app, p) => {
      const patch = checked("colors", () => parseElementColorsPatch(p.colors));
      await app.setElementColors(patch, p.replace as boolean);
      app.world.renderOnce();
      return { success: true, colors: app.getElementColors() };
    },
  },
  {
    name: "view.set_background",
    title: "Set background",
    description: "Set the canvas colour, #rrggbb or #rrggbbaa",
    params: {
      color: {
        kind: "string",
        label: "Colour",
        description: "#rrggbb or #rrggbbaa",
        default: "",
        required: true,
      },
    },
    run: (app, p) => {
      checked(
        "color",
        () => app.setBackgroundColor(p.color as string),
        `, got ${JSON.stringify(p.color)}`,
      );
      return { success: true, background: app.getBackgroundColor() };
    },
  },
  {
    name: "view.set_atom_labels",
    title: "Label atoms",
    description:
      "Label all or the selected atoms from a template of atom columns; answers with the shown and omitted counts",
    params: {
      mode: {
        kind: "enum",
        label: "Atoms",
        options: ["all", "selected", "none"],
        default: "all",
        required: true,
      },
      template: {
        kind: "string",
        label: "Template",
        description:
          "Text with {column} placeholders; {index} is the atom's row. Null labels elements",
        default: null,
        nullable: true,
      },
      maxVisible: {
        kind: "number",
        label: "Most labels",
        description: "Labels drawn at most; null for 200",
        default: null,
        nullable: true,
        integer: true,
        min: 0,
      },
    },
    run: (app, p) =>
      app.commandManager.execute(
        new SetAtomLabelsCommand(app, {
          mode: p.mode as LabelConfig["mode"],
          template: (p.template as string | null) ?? undefined,
          maxVisible: (p.maxVisible as number | null) ?? undefined,
        }),
      ),
  },
  {
    name: "view.set_mode",
    title: "Set mode",
    description: "Switch the interaction mode",
    params: {
      mode: {
        kind: "enum",
        label: "Mode",
        options: ALL_MODE_TYPES,
        default: ALL_MODE_TYPES[0],
        required: true,
      },
    },
    run: (app, p) => {
      app.setMode(p.mode as string);
      return { success: true };
    },
  },
];
