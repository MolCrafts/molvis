/**
 * Single source of truth for JSON-RPC method names exposed by
 * {@link RPCRouter}. Python `FrontendCommands` and any host tooling
 * must stay aligned with this list (see `rpc.list_methods`). A host asks
 * `rpc.list_methods` whether a method exists.
 */

/** Ordered catalog of methods the core router implements. */
export const RPC_METHODS = [
  "scene.new_frame",
  "scene.draw_frame",
  "scene.draw_atom",
  "scene.draw_bond",
  "scene.draw_box",
  "scene.commit",
  "scene.clear",
  "scene.export_frame",
  "scene.set_trajectory",
  "scene.append_frame",
  "scene.set_frame_labels",
  "scene.seek_frame",
  "scene.apply_state",
  "scene.add_data_source",
  "scene.add_mesh_overlay",
  "scene.remove_data_source",
  "scene.list_data_sources",
  "selection.get",
  "selection.select_atoms",
  "selection.clear",
  "selection.select_by_expression",
  "pipeline.list",
  "pipeline.available_modifiers",
  "pipeline.add_modifier",
  "pipeline.remove_modifier",
  "pipeline.reorder_modifier",
  "pipeline.set_enabled",
  "pipeline.set_params",
  "pipeline.set_selection_scope",
  "pipeline.set_source_owner",
  "pipeline.clear",
  "snapshot.take",
  "overlay.mark_atom",
  "overlay.unmark_atom",
  "view.set_style",
  "view.set_representation",
  "view.set_material",
  "view.color_atoms",
  "view.set_theme",
  "view.set_element_palette",
  "view.set_element_colors",
  "view.set_background",
  "view.set_mode",
  "camera.get_pose",
  "camera.set_pose",
  "camera.look_at",
  "camera.fit",
  "camera.set_projection",
  "camera.project",
  "camera.reset",
  "camera.track",
  "camera.stop_track",
  "state.get",
  "rpc.list_methods",
] as const;

export type RpcMethodName = (typeof RPC_METHODS)[number];

const METHOD_SET = new Set<string>(RPC_METHODS);

export function isRpcMethodName(method: string): method is RpcMethodName {
  return METHOD_SET.has(method);
}

export function listRpcMethods(): { methods: readonly string[] } {
  return { methods: RPC_METHODS };
}
