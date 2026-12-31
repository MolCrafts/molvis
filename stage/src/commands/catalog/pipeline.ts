import type { MolvisApp } from "../../app";
import { RemoteModifier } from "../../modifiers/RemoteModifier";
import { DataSource } from "../../pipeline/data_source";
import type { Modifier } from "../../pipeline/modifier";
import { ModifierRegistry } from "../../pipeline/modifier_registry";
import { ParamError, type ParamSpec } from "../../pipeline/param_schema";
import { SetModifierParamsCommand } from "../../pipeline/pipeline_edit";
import type { CommandSpec } from "../registry";
import { serializeEntry } from "./entries";

const ENTRY_ID: ParamSpec = {
  kind: "string",
  label: "Id",
  description: "Pipeline entry id, as pipeline.list reports it",
  default: "",
  required: true,
};

const SELECTION_SCOPE_ID: ParamSpec = {
  kind: "string",
  label: "Selection scope",
  description: "Id of the selection-producing modifier to read; null for none",
  default: null,
  nullable: true,
};

const SOURCE_OWNER_ID: ParamSpec = {
  kind: "string",
  label: "Source owner",
  description:
    "Id of the source that owns the modifier in the tree; null for none",
  default: null,
  nullable: true,
};

function findModifier(app: MolvisApp, id: string): Modifier {
  const modifier = app.modifierPipeline.modifiers().find((m) => m.id === id);
  if (!modifier) throw new ParamError([`id: no modifier '${id}'`]);
  return modifier;
}

function setSelectionScope(app: MolvisApp, id: string, scope: string | null) {
  if (!app.modifierPipeline.setSelectionScope(id, scope)) {
    throw new ParamError([
      `selection_scope_id: cannot set '${scope}' on '${id}' — rejected by pipeline`,
    ]);
  }
}

function setSourceOwner(app: MolvisApp, id: string, owner: string | null) {
  if (!app.modifierPipeline.setSourceOwner(id, owner)) {
    throw new ParamError([
      `source_owner_id: cannot set '${owner}' on '${id}' — rejected by pipeline`,
    ]);
  }
}

export const PIPELINE_COMMANDS: readonly CommandSpec[] = [
  {
    name: "pipeline.list",
    title: "List pipeline",
    description:
      "Every pipeline entry in order: sources, session and modifiers",
    params: {},
    run: (app) => ({
      modifiers: app.modifierPipeline.getEntries().map(serializeEntry),
    }),
  },
  {
    name: "pipeline.available_modifiers",
    title: "Available modifiers",
    description:
      "Every modifier type the registry can create, with its category",
    params: {},
    run: () => ({
      modifiers: ModifierRegistry.types().map((entry) => ({
        type: entry.type,
        name: entry.name,
        category: entry.category,
      })),
    }),
  },
  {
    name: "pipeline.add_modifier",
    title: "Add modifier",
    description:
      "Append a modifier by registry name, optionally scoped, owned and enabled",
    params: {
      name: {
        kind: "string",
        label: "Name",
        description: "Registry name, as pipeline.available_modifiers lists it",
        default: "",
        required: true,
      },
      selection_scope_id: SELECTION_SCOPE_ID,
      source_owner_id: SOURCE_OWNER_ID,
      enabled: { kind: "boolean", label: "Enabled", default: true },
    },
    run: async (app, p) => {
      const name = p.name as string;
      const entry = ModifierRegistry.byName(name);
      if (!entry) throw new ParamError([`name: unknown modifier '${name}'`]);
      const modifier = entry.factory();
      await app.editPipeline(async (pipeline) => {
        pipeline.addModifier(modifier);
        const scope = p.selection_scope_id as string | null;
        if (scope !== null) setSelectionScope(app, modifier.id, scope);
        const owner = p.source_owner_id as string | null;
        if (owner !== null) setSourceOwner(app, modifier.id, owner);
        modifier.enabled = p.enabled as boolean;
        await app.applyPipeline({ fullRebuild: true });
      });
      return { id: modifier.id, modifier: serializeEntry(modifier) };
    },
  },
  {
    name: "pipeline.add_remote_modifier",
    title: "Add remote modifier",
    description:
      "Append a step the controller computes: each frame goes to its function as modifier.apply and the frame it returns continues down the pipeline",
    params: {
      remote_id: {
        kind: "string",
        label: "Function",
        description: "The controller's name for the function",
        default: "",
        required: true,
      },
      name: {
        kind: "string",
        label: "Name",
        description: "Shown in the pipeline list; null uses remote_id",
        default: null,
        nullable: true,
      },
      timeout_ms: {
        kind: "number",
        label: "Timeout (ms)",
        description: "How long one frame may take in the controller",
        default: 10_000,
        integer: true,
        min: 1,
      },
    },
    run: async (app, p) => {
      const remoteId = p.remote_id as string;
      if (!remoteId.trim()) throw new ParamError(["remote_id: empty"]);
      const modifier = new RemoteModifier({
        remoteId,
        name: (p.name as string | null) ?? remoteId,
        timeoutMs: p.timeout_ms as number,
        call: () => app.modifierPipeline.session()?.call ?? null,
      });
      await app.editPipeline(async (pipeline) => {
        pipeline.addModifier(modifier);
        await app.applyPipeline({ fullRebuild: true });
      });
      return { id: modifier.id, modifier: serializeEntry(modifier) };
    },
  },
  {
    name: "pipeline.remove_modifier",
    title: "Remove modifier",
    description:
      "Remove a pipeline entry and every modifier that depends on it",
    params: { id: ENTRY_ID },
    run: async (app, p) => {
      const id = p.id as string;
      let removed: readonly { id: string }[] = [];
      await app.editPipeline(async (pipeline) => {
        removed = pipeline.removeEntry(id);
        if (removed.length === 0) {
          throw new ParamError([`id: no modifier '${id}'`]);
        }
        await app.applyPipeline({ fullRebuild: true });
      });
      return { removed_ids: removed.map((m) => m.id) };
    },
  },
  {
    name: "pipeline.reorder_modifier",
    title: "Reorder modifier",
    description: "Move a pipeline entry to a new index in the list",
    params: {
      id: ENTRY_ID,
      new_index: {
        kind: "number",
        label: "Index",
        description: "Position in the whole entry list, from 0",
        default: 0,
        integer: true,
        required: true,
      },
    },
    run: async (app, p) => {
      const id = p.id as string;
      const newIndex = p.new_index as number;
      await app.editPipeline(async (pipeline) => {
        if (!pipeline.reorderEntry(id, newIndex)) {
          throw new ParamError([
            `new_index: cannot move '${id}' to ${newIndex} — out of range, unknown id or breaks cell order`,
          ]);
        }
        await app.applyPipeline({ fullRebuild: true });
      });
      return { success: true };
    },
  },
  {
    name: "pipeline.set_enabled",
    title: "Enable modifier",
    description: "Switch a pipeline entry on or off without moving it",
    params: {
      id: ENTRY_ID,
      enabled: {
        kind: "boolean",
        label: "Enabled",
        default: true,
        required: true,
      },
    },
    run: async (app, p) => {
      const id = p.id as string;
      const entry = app.modifierPipeline.getEntries().find((e) => e.id === id);
      if (!entry) throw new ParamError([`id: no modifier '${id}'`]);
      if (entry instanceof DataSource) {
        await app.setEntryEnabled(entry, p.enabled as boolean);
        return { success: true };
      }
      await app.editPipeline(async () => {
        entry.enabled = p.enabled as boolean;
        await app.applyPipeline({ fullRebuild: true });
      });
      return { success: true };
    },
  },
  {
    // The modifier's own schema (the record project save uses) checks the
    // patch, so whatever a saved project holds an agent can set and nothing
    // else; a bad patch is refused whole, naming every problem.
    name: "pipeline.set_params",
    title: "Set modifier params",
    description:
      "Merge a patch over a modifier's declared parameters; replies with all of them",
    params: {
      id: ENTRY_ID,
      params: {
        kind: "json",
        label: "Params",
        description: "Patch of the modifier's declared parameters",
        default: {},
        format: "modifier-params",
        required: true,
      },
    },
    run: async (app, p) => {
      const modifier = findModifier(app, p.id as string);
      await app.commandManager.execute(
        new SetModifierParamsCommand(
          modifier,
          p.params as Record<string, unknown>,
          () => app.applyPipeline({ fullRebuild: true }),
        ),
      );
      // A modifier that reports on its last run (a surface's grid, its pores)
      // hands that back with the parameters it accepted.
      const report =
        "report" in modifier
          ? (modifier as { report: unknown }).report
          : undefined;
      return {
        success: true,
        params: modifier.params(),
        ...(report != null ? { report } : {}),
      };
    },
  },
  {
    name: "pipeline.set_selection_scope",
    title: "Set selection scope",
    description:
      "Point a modifier at a selection-producing modifier, or detach it",
    params: {
      id: ENTRY_ID,
      selection_scope_id: { ...SELECTION_SCOPE_ID, required: true },
    },
    run: async (app, p) => {
      await app.editPipeline(async () => {
        setSelectionScope(
          app,
          p.id as string,
          p.selection_scope_id as string | null,
        );
        await app.applyPipeline({ fullRebuild: true });
      });
      return { success: true };
    },
  },
  {
    name: "pipeline.set_source_owner",
    title: "Set source owner",
    description: "Attach a modifier under a source in the tree, or detach it",
    params: {
      id: ENTRY_ID,
      source_owner_id: { ...SOURCE_OWNER_ID, required: true },
    },
    run: async (app, p) => {
      await app.editPipeline(async () => {
        setSourceOwner(app, p.id as string, p.source_owner_id as string | null);
        await app.applyPipeline({ fullRebuild: true });
      });
      return { success: true };
    },
  },
  {
    name: "pipeline.clear",
    title: "Clear pipeline",
    description:
      "Remove every entry, the session this call arrived on included, after replying",
    params: {},
    run: async (app) => {
      // Clearing takes the session too, but the caller waits for a reply on
      // that session's socket: take the session out of the list now so
      // `clear()` sees a pipeline without it, and close it on a later task,
      // once the reply is on the wire.
      const pipeline = app.modifierPipeline;
      // A reset, like a load: the history ends (before clear() frees sources).
      app.commandManager.clearHistory();
      const session = pipeline.session();
      if (session) {
        pipeline.detachSession();
        setTimeout(() => session.onRemoved(), 0);
      }
      pipeline.clear();
      await app.applyPipeline({ fullRebuild: true });
      return { success: true };
    },
  },
];
