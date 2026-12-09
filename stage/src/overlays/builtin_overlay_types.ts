import {
  type NumberParam,
  ParamError,
  type ParamSpec,
} from "../pipeline/param_schema";
import { Arrow2DOverlay } from "./arrow2d";
import { Arrow3DOverlay } from "./arrow3d";
import type { OverlayTypeDescriptor } from "./overlay_types";
import { TextLabelOverlay } from "./text_label";
import type {
  Arrow2DProps,
  Arrow3DProps,
  TextLabelProps,
  VectorFieldProps,
} from "./types";
import { VectorFieldOverlay } from "./vector_field";

// Optional fields default to null: `overlay.add` drops null fields, so the
// overlay applies its own default.

type NumberBounds = Pick<
  NumberParam,
  "min" | "max" | "minExclusive" | "integer"
>;

const optionalNumber = (
  label: string,
  description: string,
  bounds: NumberBounds = {},
): ParamSpec => ({
  kind: "number",
  label,
  description,
  default: null,
  nullable: true,
  ...bounds,
});

const optionalString = (label: string, description: string): ParamSpec => ({
  kind: "string",
  label,
  description,
  default: null,
  nullable: true,
});

const optionalHex = (description: string): ParamSpec => ({
  kind: "color",
  label: "Color",
  description,
  default: null,
  nullable: true,
});

const point = (label: string, description: string): ParamSpec => ({
  kind: "vector3",
  label,
  description,
  default: [0, 0, 0],
  required: true,
});

const flatList = (label: string, description: string): ParamSpec => ({
  kind: "list",
  label,
  description,
  default: [],
  item: { kind: "number", label: "Value", default: 0 },
  required: true,
});

const NAME = optionalString("Name", "Display name");
const HEAD_RATIO = optionalNumber(
  "Head ratio",
  "Share of the length in the head",
  { min: 0, max: 1 },
);

export const ARROW3D_TYPE: OverlayTypeDescriptor<Arrow3DProps> = {
  type: "arrow3d",
  label: "3D arrow",
  params: {
    from: point("From", "Arrow start, Å"),
    to: point("To", "Arrow end, Å"),
    color: optionalHex("#RRGGBB; null for red"),
    opacity: optionalNumber("Opacity", "0 to 1", { min: 0, max: 1 }),
    shaftRadius: optionalNumber("Shaft radius", "Å", { min: 0 }),
    headRatio: HEAD_RATIO,
    headRadius: optionalNumber("Head radius", "Å; null for 3× the shaft", {
      min: 0,
    }),
    name: NAME,
  },
  create: (app, props) => Arrow3DOverlay.create(app.scene, props),
};

export const ARROW2D_TYPE: OverlayTypeDescriptor<Arrow2DProps> = {
  type: "arrow2d",
  label: "2D arrow",
  params: {
    from: point("From", "Arrow start, Å"),
    to: point("To", "Arrow end, Å"),
    color: optionalHex("#RRGGBB; null for blue"),
    strokeWidth: optionalNumber("Stroke width", "Å", { min: 0 }),
    headSize: optionalNumber("Head size", "Times the stroke width", {
      min: 0,
    }),
    dashed: { kind: "boolean", label: "Dashed", default: false },
    billboard: {
      kind: "boolean",
      label: "Billboard",
      description: "Face the camera",
      default: false,
    },
    name: NAME,
  },
  create: (app, props) => Arrow2DOverlay.create(app.scene, props),
};

export const TEXT_LABEL_TYPE: OverlayTypeDescriptor<TextLabelProps> = {
  type: "text_label",
  label: "Text label",
  params: {
    position: point("Position", "Label anchor, Å"),
    text: { kind: "string", label: "Text", default: "", required: true },
    color: optionalString("Color", "CSS color; null for white"),
    fontSize: optionalNumber("Font size", "Pixels", { min: 0 }),
    background: optionalString("Background", "CSS color; null is transparent"),
    billboard: {
      kind: "boolean",
      label: "Billboard",
      description: "Face the camera",
      default: true,
    },
    anchorAtomId: optionalNumber("Anchor atom", "Atom the label follows", {
      min: 0,
      integer: true,
    }),
    offset: {
      kind: "vector3",
      label: "Offset",
      description: "From the anchor, Å",
      default: [0, 0, 0],
    },
    name: NAME,
  },
  create: (app, props) =>
    TextLabelOverlay.create(app.scene, props, app.overlayManager.labelTexture),
};

export const VECTOR_FIELD_TYPE: OverlayTypeDescriptor<
  Omit<VectorFieldProps, "positions" | "vectors"> & {
    positions: ArrayLike<number>;
    vectors: ArrayLike<number>;
  }
> = {
  type: "vector_field",
  label: "Vector field",
  params: {
    positions: flatList("Positions", "Flat N×3 arrow origins, Å"),
    vectors: flatList("Vectors", "Flat N×3 arrow vectors"),
    scale: optionalNumber("Scale", "Arrow length multiplier", { min: 0 }),
    colorMode: {
      kind: "enum",
      label: "Color mode",
      options: ["uniform", "magnitude", "direction"],
      default: "magnitude",
    },
    color: optionalHex("#RRGGBB for uniform mode; null for blue"),
    maxArrows: optionalNumber("Max arrows", "Arrows drawn", {
      min: 1,
      integer: true,
    }),
    shaftRadius: optionalNumber("Shaft radius", "Å", { min: 0 }),
    headRatio: HEAD_RATIO,
    name: NAME,
  },
  create: (app, props) => {
    const [n, m] = [props.positions.length, props.vectors.length];
    if (n % 3 !== 0 || n !== m) {
      throw new ParamError([
        "positions, vectors: must be equal-length flat N×3 lists",
      ]);
    }
    return VectorFieldOverlay.create(app.scene, {
      ...props,
      positions: Float32Array.from(props.positions),
      vectors: Float32Array.from(props.vectors),
    });
  },
};
