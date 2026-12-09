import { expect, it } from "@rstest/core";
import { getAllAcceptExtensions } from "../../src/io/formats";
import { isProjectPath, PROJECT_FILE_SUFFIX } from "../../src/project";

it("knows a project file by its suffix, whatever its case", () => {
  expect(isProjectPath("scene.molvis.json")).toBe(true);
  expect(isProjectPath("Scene.MOLVIS.JSON")).toBe(true);
  expect(isProjectPath("data.json")).toBe(false);
  expect(isProjectPath("scene.molvis")).toBe(false);
});

it("offers project files in the open dialog", () => {
  expect(getAllAcceptExtensions().split(",")).toContain(PROJECT_FILE_SUFFIX);
});
