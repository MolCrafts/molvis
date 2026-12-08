import { describe, expect, it } from "@rstest/core";
import { bottomPanelDefaultSize } from "../../src/components/viewer/WorkbenchBottomPanel";

describe("bottomPanelDefaultSize", () => {
  it("opens at the panel's declared share of the workbench", () => {
    expect(bottomPanelDefaultSize({ defaultSize: 0.45 })).toBe("45%");
    expect(bottomPanelDefaultSize({ defaultSize: 1 })).toBe("100%");
  });

  it("falls back to a fixed height when the panel declares none or a share out of range", () => {
    expect(bottomPanelDefaultSize(undefined)).toBe(220);
    expect(bottomPanelDefaultSize({})).toBe(220);
    expect(bottomPanelDefaultSize({ defaultSize: 0 })).toBe(220);
    expect(bottomPanelDefaultSize({ defaultSize: 45 })).toBe(220);
    expect(bottomPanelDefaultSize({ defaultSize: Number.NaN })).toBe(220);
  });
});
