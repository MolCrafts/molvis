import { PipelineOutputs } from "@molcrafts/molvis-stage";
import { describe, expect, it } from "@rstest/core";
import { stepSeriesKeys } from "../../src/ui/modes/view/pipeline/StepSeries";

describe("stepSeriesKeys", () => {
  it("lists the step's own numeric attributes, sorted", () => {
    const outputs = new PipelineOutputs();
    outputs.attributes.set("com.clusters", 3);
    outputs.attributes.set("com.axis", [1, 0, 0]);
    outputs.attributes.set("comet.count", 7);
    outputs.attributes.set("Alpha.count", 2);
    outputs.attributes.set("com.a", 1);
    expect(stepSeriesKeys(outputs, "com")).toEqual(["com.a", "com.clusters"]);
  });

  it("is empty before the first run", () => {
    expect(stepSeriesKeys(null, "com")).toEqual([]);
  });
});
