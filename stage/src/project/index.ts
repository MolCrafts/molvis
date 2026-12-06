export { hydrateProject } from "./hydrate";
export { upgradeProject } from "./migrate";
export {
  listProjectStates,
  type ProjectStateProvider,
  registerProjectState,
} from "./plugin_state";
export {
  frameToPortable,
  portableToFrame,
} from "./portable_frame";
export { serializeProject, serializeProjectJson } from "./serialize";
export {
  DATA_SOURCE_TYPE,
  isProjectPath,
  MOLVIS_PROJECT_FORMAT,
  type MolvisProject,
  type PortableBuffer,
  type PortableFrame,
  PROJECT_FILE_SUFFIX,
  type ProjectDataSourcePayload,
  type ProjectObject,
  type ProjectPipelineEntry,
  type ProjectViewState,
} from "./types";

import { isProjectPath, PROJECT_FILE_SUFFIX } from "./types";

/** Trigger a browser download of a project JSON document. */
export function downloadProjectJson(
  json: string,
  filename = `scene${PROJECT_FILE_SUFFIX}`,
): void {
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = isProjectPath(filename)
    ? filename
    : `${filename.replace(/\.json$/i, "")}${PROJECT_FILE_SUFFIX}`;
  a.click();
  URL.revokeObjectURL(url);
}
