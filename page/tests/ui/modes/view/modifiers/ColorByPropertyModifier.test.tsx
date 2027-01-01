import * as fluent from "@fluentui/react-components" with {
  rstest: "importActual",
};
import type {
  ColorByPropertyModifier as CoreModifier,
  Molvis,
} from "@molcrafts/molvis-stage";
import { expect, it, rstest } from "@rstest/core";
import { renderToStaticMarkup } from "react-dom/server";
import { ColorByPropertyModifier } from "@/ui/modes/view/modifiers/ColorByPropertyModifier";

rstest.mock("@molcrafts/molvis-stage", () => ({
  listContinuousColorMaps: () => ["viridis", "test-ramp"],
  getColorMap: (name: string) => ({
    colors:
      name === "test-ramp"
        ? [
            [0, 0, 1],
            [1, 1, 1],
            [1, 0, 0],
          ]
        : [
            [0, 0, 0],
            [1, 1, 1],
          ],
  }),
}));

rstest.mock("@/components/viewer/PipelineOperationProvider", () => ({
  usePipelineOperation: () => ({
    running: false,
    run: (task: () => void) => task(),
  }),
}));

// Capture Fluent's change callbacks while rendering the panel without a DOM.
const controls = rstest.hoisted(() => ({
  select: rstest.fn(),
  toggle: rstest.fn(),
}));
rstest.mock("@fluentui/react-components", () => {
  return {
    ...fluent,
    Select: (props: fluent.SelectProps) => {
      if (props["aria-label"] === "Color map") controls.select(props);
      return <fluent.Select {...props} />;
    },
    Switch: (props: fluent.SwitchProps) => {
      if (props["aria-label"] === "Reverse color map") controls.toggle(props);
      return <fluent.Switch {...props} />;
    },
  };
});

it("reapplies the selected numeric map and direction and displays the matching legend", () => {
  const modifier = {
    id: "color",
    columnName: "charge",
    availableColumns: [{ name: "charge", dtype: "f64" }],
    detectedRange: { min: -2, max: 3 },
    range: null,
    colorMap: "viridis",
    reverse: false,
    categorical: false,
  } as CoreModifier;
  const applyPipeline = rstest.fn();
  const app = { applyPipeline } as unknown as Molvis;
  const render = () =>
    renderToStaticMarkup(
      <ColorByPropertyModifier
        modifier={modifier}
        app={app}
        onUpdate={() => {}}
      />,
    );

  expect(render()).toContain("test-ramp");
  const select = controls.select.mock.lastCall?.[0];
  expect(select.value).toBe("viridis");
  select.onChange(null, { value: "test-ramp" });
  expect(modifier.colorMap).toBe("test-ramp");
  expect(applyPipeline).toHaveBeenCalledWith({ fullRebuild: true });

  const forward = render();
  expect(forward).toContain("charge: test-ramp scale from -2 to 3");
  expect(forward).toContain(
    "to right in srgb-linear, color(srgb-linear 0 0 1), color(srgb-linear 1 1 1), color(srgb-linear 1 0 0)",
  );
  const toggle = controls.toggle.mock.lastCall?.[0];
  expect(toggle.checked).toBe(false);
  toggle.onChange(null, { checked: true });
  expect(modifier.reverse).toBe(true);
  expect(applyPipeline).toHaveBeenCalledTimes(2);
  const reversed = render();
  expect(reversed).toContain("charge: reversed test-ramp scale from -2 to 3");
  expect(reversed).toContain(
    "to left in srgb-linear, color(srgb-linear 0 0 1)",
  );
  expect(controls.toggle.mock.lastCall?.[0].checked).toBe(true);
  expect(controls.select.mock.lastCall?.[0].value).toBe("test-ramp");

  modifier.categorical = true;
  const categorical = render();
  expect(categorical).not.toContain("test-ramp");
  expect(categorical).not.toContain("Reverse color map");
});
