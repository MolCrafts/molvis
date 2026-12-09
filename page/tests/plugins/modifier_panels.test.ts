/**
 * Panel resolution: a hand-written panel wins; every other modifier with
 * declared parameters gets the panel its schema describes.
 */

import {
  HideSelectionModifier,
  SliceModifier,
  SmoothTrajectoryModifier,
  UnwrapTrajectoriesModifier,
} from "@molcrafts/molvis-stage";
import { describe, expect, it } from "@rstest/core";
import { registerBuiltinModifierPanels } from "../../src/plugins/contributions/builtins";
import { resolveModifierPanel } from "../../src/plugins/contributions/modifier_panels";
import { SchemaParamsPanel } from "../../src/ui/modes/view/modifiers/SchemaParamsPanel";

describe("modifier panel resolution", () => {
  registerBuiltinModifierPanels();

  it("gives a modifier without a hand-written panel its schema panel", () => {
    expect(resolveModifierPanel(new SmoothTrajectoryModifier())).toBe(
      SchemaParamsPanel,
    );
    expect(resolveModifierPanel(new UnwrapTrajectoriesModifier())).toBe(
      SchemaParamsPanel,
    );
  });

  it("keeps a hand-written panel where one is registered", () => {
    const panel = resolveModifierPanel(new SliceModifier());
    expect(panel).not.toBeNull();
    expect(panel).not.toBe(SchemaParamsPanel);
    expect(resolveModifierPanel(new HideSelectionModifier())).not.toBe(
      SchemaParamsPanel,
    );
  });
});
