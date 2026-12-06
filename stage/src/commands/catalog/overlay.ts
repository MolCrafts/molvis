import { getCameraProjection } from "../../camera/control";
import type { MarkAtomProps } from "../../overlays/types";
import {
  ParamError,
  type ParamFields,
  type ParamSpec,
  type ParamValues,
  validateCall,
} from "../../pipeline/param_schema";
import { MarkAtomCommand, UnmarkAtomCommand } from "../mark_atom";
import {
  AddOverlayCommand,
  RemoveOverlayCommand,
  UpdateOverlayCommand,
} from "../overlays";
import type { CommandSpec } from "../registry";
import { TakeSnapshotCommand } from "../snapshot";

type Vec3 = [number, number, number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `values` without its null fields, so the overlay applies its own defaults. */
function withoutNulls(values: ParamValues): ParamValues {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== null),
  );
}

/** A nested object checked against `fields`, problems prefixed with `name`. */
function nested(
  fields: ParamFields,
  value: unknown,
  name: string,
): ParamValues {
  if (!isRecord(value)) {
    throw new ParamError([`${name}: must be an object or null`]);
  }
  try {
    return withoutNulls(validateCall(fields, value));
  } catch (error) {
    if (!(error instanceof ParamError)) throw error;
    throw new ParamError(error.problems.map((p) => `${name}.${p}`));
  }
}

const optionalNumber = (
  label: string,
  description: string,
  extra: {
    min?: number;
    max?: number;
    minExclusive?: boolean;
    integer?: boolean;
  } = {},
): ParamSpec => ({
  kind: "number",
  label,
  description,
  default: null,
  nullable: true,
  ...extra,
});

const optionalString = (label: string, description: string): ParamSpec => ({
  kind: "string",
  label,
  description,
  default: null,
  nullable: true,
});

const point = (label: string, description: string): ParamSpec => ({
  kind: "list",
  label,
  description,
  default: [],
  item: { kind: "number", label: "Component", default: 0 },
});

// ── overlay.mark_atom ────────────────────────────────────────────────────────

const MARK_SHAPE_FIELDS: ParamFields = {
  kind: { kind: "enum", label: "Kind", options: ["sphere"], default: "sphere" },
  color: {
    kind: "color",
    label: "Color",
    description: "Halo color; null for amber",
    default: null,
    nullable: true,
  },
  opacity: optionalNumber("Opacity", "0 to 1; null for 0.35", {
    min: 0,
    max: 1,
  }),
  radius: optionalNumber("Radius", "Halo radius, Å; null for 1.5× the atom", {
    min: 0,
    minExclusive: true,
  }),
  segments: optionalNumber("Segments", "Sphere tessellation; null for 24", {
    min: 3,
    integer: true,
  }),
};

const MARK_LABEL_FIELDS: ParamFields = {
  text: { kind: "string", label: "Text", default: "", required: true },
  color: optionalString("Color", "CSS color; null contrasts the background"),
  fontSize: optionalNumber("Font size", "Pixels; null tracks the atom size", {
    min: 0,
  }),
  background: optionalString("Background", "CSS color; null is transparent"),
  offset: {
    kind: "vector3",
    label: "Offset",
    description: "From the mark center, Å",
    default: [0, 0, 0],
  },
};

// ── overlay.add ──────────────────────────────────────────────────────────────

const OVERLAY_TYPES = [
  "arrow3d",
  "arrow2d",
  "text_label",
  "vector_field",
] as const;
type OverlayType = (typeof OVERLAY_TYPES)[number];

/** The props each overlay type takes; starred ones it needs. */
const OVERLAY_PROPS: Record<OverlayType, readonly string[]> = {
  arrow3d: [
    "from*",
    "to*",
    "color",
    "opacity",
    "shaftRadius",
    "headRatio",
    "headRadius",
    "name",
  ],
  arrow2d: [
    "from*",
    "to*",
    "color",
    "strokeWidth",
    "headSize",
    "dashed",
    "billboard",
    "name",
  ],
  text_label: [
    "position*",
    "text*",
    "color",
    "fontSize",
    "background",
    "billboard",
    "anchorAtomId",
    "offset",
    "name",
  ],
  vector_field: [
    "positions*",
    "vectors*",
    "scale",
    "colorMode",
    "color",
    "maxArrows",
    "shaftRadius",
    "headRatio",
    "name",
  ],
};

const VECTOR_COLOR_MODES = ["uniform", "magnitude", "direction"];

const flatList = (label: string, description: string): ParamSpec => ({
  kind: "list",
  label,
  description,
  default: [],
  item: { kind: "number", label: "Value", default: 0 },
});

const optionalFlag = (label: string, description: string): ParamSpec => ({
  kind: "json",
  label,
  description,
  default: null,
  format: "boolean",
});

/** Every prop of every overlay type; `run` keeps the ones `type` takes. */
const OVERLAY_ADD_FIELDS: ParamFields = {
  type: {
    kind: "enum",
    label: "Type",
    options: OVERLAY_TYPES,
    default: OVERLAY_TYPES[0],
    required: true,
  },
  from: point("From", "Arrow start, Å (arrow3d, arrow2d)"),
  to: point("To", "Arrow end, Å (arrow3d, arrow2d)"),
  position: point("Position", "Label anchor, Å (text_label)"),
  text: optionalString("Text", "Label text (text_label)"),
  offset: point("Offset", "Label offset from its anchor, Å (text_label)"),
  anchorAtomId: optionalNumber("Anchor atom", "Atom the label follows", {
    min: 0,
    integer: true,
  }),
  positions: flatList("Positions", "Flat N×3 arrow origins, Å (vector_field)"),
  vectors: flatList("Vectors", "Flat N×3 arrow vectors (vector_field)"),
  color: optionalString("Color", "Hex for arrows, CSS for labels"),
  opacity: optionalNumber("Opacity", "0 to 1 (arrow3d)", { min: 0, max: 1 }),
  shaftRadius: optionalNumber("Shaft radius", "Å (arrow3d, vector_field)", {
    min: 0,
  }),
  headRatio: optionalNumber("Head ratio", "Share of length in the head", {
    min: 0,
    max: 1,
  }),
  headRadius: optionalNumber("Head radius", "Å (arrow3d)", { min: 0 }),
  strokeWidth: optionalNumber("Stroke width", "Å (arrow2d)", { min: 0 }),
  headSize: optionalNumber("Head size", "Times the stroke width (arrow2d)", {
    min: 0,
  }),
  dashed: optionalFlag("Dashed", "Dashed line (arrow2d)"),
  billboard: optionalFlag("Billboard", "Face the camera (arrow2d, text_label)"),
  fontSize: optionalNumber("Font size", "Pixels (text_label)", { min: 0 }),
  background: optionalString("Background", "CSS color (text_label)"),
  scale: optionalNumber("Scale", "Arrow length multiplier (vector_field)", {
    min: 0,
  }),
  colorMode: optionalString(
    "Color mode",
    "uniform, magnitude or direction (vector_field)",
  ),
  maxArrows: optionalNumber("Max arrows", "Arrows drawn (vector_field)", {
    min: 1,
    integer: true,
  }),
  name: optionalString("Name", "Display name"),
};

function isGiven(value: unknown): boolean {
  return value !== null && !(Array.isArray(value) && value.length === 0);
}

/** The props of `p` its overlay type takes, checked and converted. */
function overlayProps(type: OverlayType, p: ParamValues): ParamValues {
  const allowed = OVERLAY_PROPS[type];
  const keys = new Set(allowed.map((k) => k.replace("*", "")));
  const problems: string[] = [];
  for (const k of allowed) {
    if (k.endsWith("*") && !isGiven(p[k.slice(0, -1)])) {
      problems.push(`${k.slice(0, -1)}: required for ${type}`);
    }
  }
  const props: ParamValues = {};
  for (const [key, value] of Object.entries(p)) {
    if (key === "type" || !isGiven(value)) continue;
    if (!keys.has(key)) {
      problems.push(`${key}: ${type} does not take it`);
    } else if (["from", "to", "position", "offset"].includes(key)) {
      if ((value as number[]).length !== 3) {
        problems.push(`${key}: must hold three numbers`);
      }
      props[key] = value as Vec3;
    } else if (key === "dashed" || key === "billboard") {
      if (typeof value !== "boolean")
        problems.push(`${key}: must be a boolean`);
      props[key] = value;
    } else if (
      key === "colorMode" &&
      !VECTOR_COLOR_MODES.includes(value as string)
    ) {
      problems.push(
        `colorMode: must be one of ${VECTOR_COLOR_MODES.join(", ")}`,
      );
    } else if (key === "positions" || key === "vectors") {
      props[key] = Float32Array.from(value as number[]);
    } else {
      props[key] = value;
    }
  }
  if (type === "vector_field") {
    const [n, m] = [p.positions, p.vectors].map((v) => (v as number[]).length);
    if (n % 3 !== 0 || n !== m) {
      problems.push("positions, vectors: must be equal-length flat N×3 lists");
    }
  }
  if (problems.length > 0) throw new ParamError(problems);
  return props;
}

// ── Commands ─────────────────────────────────────────────────────────────────

const OVERLAY_ID: ParamSpec = {
  kind: "string",
  label: "Overlay",
  description:
    "Overlay id, as `overlay.add` or `overlay.mark_atom` returned it",
  default: "",
  required: true,
};

function overlayId(p: ParamValues): string {
  const id = p.id as string;
  if (id === "") throw new ParamError(["id: must be a non-empty string"]);
  return id;
}

export const OVERLAY_COMMANDS: readonly CommandSpec[] = [
  {
    name: "overlay.mark_atom",
    title: "Mark atom",
    description:
      "Ring an atom with a halo and/or a label that follows it across frames",
    params: {
      anchorAtomId: {
        kind: "number",
        label: "Atom",
        description: "Atom id; marks follow atoms, never coordinates",
        default: 0,
        integer: true,
        min: 0,
        required: true,
      },
      shape: {
        kind: "json",
        label: "Shape",
        description:
          "Halo: { kind, color, opacity, radius, segments }; null for no halo",
        default: {},
        format: "mark-shape",
      },
      label: {
        kind: "json",
        label: "Label",
        description:
          "Text label: { text, color, fontSize, background, offset }; null for none",
        default: null,
        format: "mark-label",
      },
      name: optionalString("Name", "Display name"),
    },
    run: async (app, p) => {
      const props = {
        anchorAtomId: p.anchorAtomId as number,
        shape:
          p.shape === null ? null : nested(MARK_SHAPE_FIELDS, p.shape, "shape"),
        label:
          p.label === null ? null : nested(MARK_LABEL_FIELDS, p.label, "label"),
        ...(p.name === null ? {} : { name: p.name as string }),
      } as MarkAtomProps;
      return {
        id: (await app.commandManager.execute(new MarkAtomCommand(app, props)))
          .id,
      };
    },
  },
  {
    name: "overlay.unmark_atom",
    title: "Unmark atom",
    description: "Remove a mark by id; an unknown id does nothing",
    params: { id: OVERLAY_ID },
    run: async (app, p) => {
      await app.commandManager.execute(
        new UnmarkAtomCommand(app, { id: overlayId(p) }),
      );
      return { success: true };
    },
  },
  {
    name: "overlay.add",
    title: "Add overlay",
    description:
      "Draw an arrow, a text label or a vector field over the scene; answers with its id",
    params: OVERLAY_ADD_FIELDS,
    run: async (app, p) => {
      const type = p.type as OverlayType;
      const spec = { type, ...overlayProps(type, p) };
      return {
        id: (
          await app.commandManager.execute(
            new AddOverlayCommand(
              app,
              spec as ConstructorParameters<typeof AddOverlayCommand>[1],
            ),
          )
        ).id,
      };
    },
  },
  {
    name: "overlay.update",
    title: "Update overlay",
    description:
      "Change some props of an overlay; fields left out keep their value",
    params: {
      id: OVERLAY_ID,
      patch: {
        kind: "json",
        label: "Patch",
        description: "Props to change, as `overlay.add` names them",
        default: {},
        format: "overlay-patch",
        required: true,
      },
    },
    run: async (app, p) => {
      const id = overlayId(p);
      if (!isRecord(p.patch)) {
        throw new ParamError(["patch: must be an object"]);
      }
      const overlay = app.overlayManager.get(id);
      if (!overlay) throw new ParamError([`id: no overlay '${id}'`]);
      if (typeof (overlay as { update?: unknown }).update !== "function") {
        throw new ParamError([`id: overlay '${id}' cannot be updated`]);
      }
      await app.commandManager.execute(
        new UpdateOverlayCommand(app, { id, patch: p.patch }),
      );
      return { success: true };
    },
  },
  {
    name: "overlay.remove",
    title: "Remove overlay",
    description: "Remove an overlay by id; an unknown id does nothing",
    params: { id: OVERLAY_ID },
    run: async (app, p) => {
      await app.commandManager.execute(
        new RemoveOverlayCommand(app, { id: overlayId(p) }),
      );
      return { success: true };
    },
  },
  {
    name: "snapshot.take",
    title: "Snapshot",
    description:
      "The view as a PNG data URL, with its scale and crop rectangle",
    params: {
      scale: {
        kind: "number",
        label: "Scale",
        description: "Output size as a multiple of the canvas size",
        default: 1,
        min: 0,
        minExclusive: true,
      },
      transparent: {
        kind: "json",
        label: "Transparent",
        description: "Transparent background; null means only when cropped",
        default: null,
        format: "boolean",
      },
      axes: {
        kind: "boolean",
        label: "Axes",
        description: "Draw the axis gizmo (scale-1 opaque uncropped only)",
        default: true,
      },
      crop_margin: {
        kind: "number",
        label: "Crop margin",
        description: "Crop to the content with this margin; null keeps all",
        default: null,
        nullable: true,
        integer: true,
        min: 0,
        unit: "px",
      },
    },
    run: (app, p) => {
      const options = {
        scale: p.scale,
        transparent: p.transparent ?? undefined,
        axes: p.axes,
        cropMargin: p.crop_margin,
      };
      let command: TakeSnapshotCommand;
      try {
        command = new TakeSnapshotCommand(app, options);
      } catch (error) {
        // The options checks are the caller's fault: report them as params.
        throw new ParamError([(error as Error).message]);
      }
      return command.do();
    },
  },
  {
    name: "state.get",
    title: "App state",
    description:
      "Selection, mode, frame position and appearance, to seed a controller's cache",
    params: {},
    run: (app) => {
      const meta = app.primary.selection.getSelectedMeta();
      const style = app.styleManager;
      return {
        selection: {
          atom_ids: meta.atoms.atomId,
          bond_ids: meta.bonds.bondId,
        },
        // `app.mode` reaches the scene, the canvas and its React fiber —
        // serializing it throws on the cycle and the reply is never sent.
        // Send the ModeId, matching `event.mode_changed`.
        mode: app.mode?.name ?? null,
        frame_index: app.currentFrame,
        total_frames: app.system.trajectory?.length ?? 0,
        appearance: {
          representation: style.getRepresentation(),
          coloring: {
            categoricalTheme: style.getCategoricalTheme(),
            elementPalette: style.getElementPalette(),
            elementColors: style.getElementColors(),
            bondColorMode: style.getBondColorMode(),
          },
          materials: {
            atom: style.getMaterial("atom"),
            bond: style.getMaterial("bond"),
          },
          lighting: app.settings.getLighting(),
          effects: app.settings.getEffects(),
          background: app.getBackgroundColor(),
          projection: getCameraProjection(app),
        },
      };
    },
  },
];
