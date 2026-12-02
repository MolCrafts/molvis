import { expect, it } from "@rstest/core";
import {
  SIDE_PANEL_DEFAULT,
  SIDE_PANEL_MAX,
  SIDE_PANEL_MIN,
} from "../src/lib/layout";

it("starts the side panels within their usable range and reserves the wide screen for the canvas", () => {
  expect(SIDE_PANEL_MIN).toBe("20rem");
  expect(SIDE_PANEL_MAX).toBe("24rem");
  expect(SIDE_PANEL_DEFAULT).toBeGreaterThanOrEqual(320);
  expect(SIDE_PANEL_DEFAULT).toBeLessThanOrEqual(384);
});
