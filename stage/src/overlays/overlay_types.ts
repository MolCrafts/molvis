import type { MolvisApp } from "../app";
import { ParamError, type ParamFields } from "../pipeline/param_schema";
import {
  ARROW2D_TYPE,
  ARROW3D_TYPE,
  TEXT_LABEL_TYPE,
  VECTOR_FIELD_TYPE,
} from "./builtin_overlay_types";
import type { Overlay } from "./types";

/**
 * An overlay kind that can be built by name: `overlay.add` validates a
 * caller's props against `params` and calls `create`, and undoing a removal
 * calls `create` again with the removed overlay's `props`. So `create` must
 * accept both the checked props (null fields dropped) and the props an
 * overlay of this type exposes.
 */
export interface OverlayTypeDescriptor<P extends object = object> {
  /** Name callers pass as `overlay.add`'s `type`; the overlay's `type` tag. */
  readonly type: string;
  /** Short UI label. */
  readonly label?: string;
  /** The props `overlay.add` accepts, checked before `create` sees them. */
  readonly params: ParamFields;
  create(app: MolvisApp, props: P): Overlay;
}

const overlayTypes = new Map<string, OverlayTypeDescriptor>();

/**
 * Make `descriptor.type` buildable by name. A second registration of one type
 * is refused. Returns a remover.
 */
export function registerOverlayType<P extends object>(
  descriptor: OverlayTypeDescriptor<P>,
): () => void {
  if (overlayTypes.has(descriptor.type)) {
    throw new Error(`Overlay type '${descriptor.type}' is already registered`);
  }
  // The registry hands `create` the props its own `params` checked.
  const entry = descriptor as unknown as OverlayTypeDescriptor;
  overlayTypes.set(descriptor.type, entry);
  return () => {
    if (overlayTypes.get(descriptor.type) === entry) {
      overlayTypes.delete(descriptor.type);
    }
  };
}

/** The registered type `type`; a `ParamError` naming the known ones if none. */
export function getOverlayType(type: string): OverlayTypeDescriptor {
  const descriptor = overlayTypes.get(type);
  if (!descriptor) {
    throw new ParamError([
      `type: unknown overlay type '${type}'; known: ${[...overlayTypes.keys()].join(", ")}`,
    ]);
  }
  return descriptor;
}

/** Every registered overlay type, in registration order. */
export function listOverlayTypes(): readonly OverlayTypeDescriptor[] {
  return [...overlayTypes.values()];
}

// Built-in types go through the same door a plugin's do.
registerOverlayType(ARROW3D_TYPE);
registerOverlayType(ARROW2D_TYPE);
registerOverlayType(TEXT_LABEL_TYPE);
registerOverlayType(VECTOR_FIELD_TYPE);
