import { ParamError } from "../../pipeline/param_schema";
import { CommandRegistry, type CommandSpec } from "../registry";
import { ANALYSIS_COMMANDS } from "./analysis";
import { CAMERA_COMMANDS } from "./camera";
import { EDIT_COMMANDS } from "./edit";
import { EVENT_COMMANDS } from "./events";
import { HISTORY_COMMANDS } from "./history";
import { IO_COMMANDS } from "./io";
import { MEASURE_COMMANDS } from "./measure";
import { OVERLAY_COMMANDS } from "./overlay";
import { PIPELINE_COMMANDS } from "./pipeline";
import { SCENE_COMMANDS } from "./scene";
import { SELECTION_COMMANDS } from "./selection";
import { VIEW_COMMANDS } from "./view";

/**
 * The app's commands — scene edits, view and camera changes, the pipeline,
 * overlays and snapshots — in one registry. RPC dispatches through it and
 * `rpc.describe` publishes it; a plugin adds its own with `register`.
 */
export const commands = new CommandRegistry();

const RPC_COMMANDS: readonly CommandSpec[] = [
  {
    name: "rpc.list_methods",
    title: "List methods",
    description: "Every command name a caller can send",
    params: {},
    run: () => ({ methods: commands.list() }),
  },
  {
    name: "rpc.describe",
    title: "Describe commands",
    description:
      "Every command with its title, description and params JSON Schema; `name` narrows to one",
    params: {
      name: {
        kind: "string",
        label: "Name",
        description: "One command to describe; null describes all",
        default: null,
        nullable: true,
      },
    },
    run: (_app, p) => {
      const name = p.name as string | null;
      if (name === null) return { commands: commands.describeAll() };
      if (!commands.has(name)) {
        throw new ParamError([`name: no command '${name}'`]);
      }
      return { commands: [commands.describe(name)] };
    },
  },
];

for (const spec of [
  ...SCENE_COMMANDS,
  ...SELECTION_COMMANDS,
  ...PIPELINE_COMMANDS,
  ...VIEW_COMMANDS,
  ...CAMERA_COMMANDS,
  ...OVERLAY_COMMANDS,
  ...HISTORY_COMMANDS,
  ...IO_COMMANDS,
  ...ANALYSIS_COMMANDS,
  ...MEASURE_COMMANDS,
  ...EDIT_COMMANDS,
  ...EVENT_COMMANDS,
  ...RPC_COMMANDS,
]) {
  commands.register(spec);
}
