import { DATA_SOURCE_CATEGORY, DataSource } from "../../pipeline/data_source";
import type { PipelineEntry } from "../../pipeline/entry";
import type { Modifier } from "../../pipeline/modifier";
import { SESSION_CATEGORY, Session } from "../../pipeline/session";

/**
 * Serialize one pipeline row for `pipeline.list`.
 *
 * Sources and modifiers share the identity fields and diverge after that. A
 * source reports `capabilities: []` and null scope/ownership because it has
 * none — it contributes a trajectory rather than transforming a frame, so it
 * consumes no selection and is owned by nothing. A session does the same:
 * it is a connection, not a modifier, and has no capability set. (Before
 * sources left the modifier hierarchy this field read `["transforms-data"]`,
 * inherited from a base class whose `apply()` returned its input unchanged.)
 * The keys stay present so consumers can iterate them uniformly.
 */
export function serializeEntry(entry: PipelineEntry): Record<string, unknown> {
  if (entry instanceof Session) {
    return {
      id: entry.id,
      name: entry.name,
      capabilities: [],
      enabled: entry.enabled,
      selection_scope_id: null,
      source_owner_id: null,
      category: SESSION_CATEGORY,
      address: entry.address,
    };
  }

  if (entry instanceof DataSource) {
    const source: Record<string, unknown> = {
      id: entry.id,
      name: entry.name,
      capabilities: [],
      enabled: entry.enabled,
      selection_scope_id: null,
      source_owner_id: null,
      category: DATA_SOURCE_CATEGORY,
      type_name: entry.constructor.name,
      filename: entry.filename,
      source_type: entry.sourceType,
    };
    if (entry.contributedBlocks.length > 0) {
      source.contributed_blocks = [...entry.contributedBlocks];
    }
    return source;
  }

  const modifier = entry as Modifier;
  return {
    id: modifier.id,
    type: modifier.typeId,
    name: modifier.name,
    capabilities: Array.from(modifier.capabilities),
    enabled: modifier.enabled,
    selection_scope_id: modifier.selectionScopeId,
    source_owner_id: modifier.sourceOwnerId,
  };
}
