/**
 * Stage-surface capabilities enabled after the engine is up.
 *
 * Heavy work `import()`s inside `enable`. Outline loads
 * `buildStructureOutline` dynamically so the webview entry stays light.
 */

import type { HostApi } from "./errorBoundary";

export type CapabilityId = "outline" | "settings";

export type CapabilityStatus = "loading" | "ready" | "error" | "disabled";

const loadStage = () => import("@molcrafts/molvis-stage");
type Stage = Awaited<ReturnType<typeof loadStage>>;

export interface CapabilityContext {
  app: InstanceType<Stage["Molvis"]>;
  host: HostApi;
  loadOutline?: () => Promise<Pick<Stage, "buildStructureOutline">>;
}

export interface Capability {
  id: CapabilityId;
  enable?(ctx: CapabilityContext): void | Promise<void>;
  disable?(ctx: CapabilityContext): void;
}

export interface CapabilityRegistry {
  enable(id: string): Promise<void>;
  disable(id: string): void;
  isEnabled(id: string): boolean;
  dispose(): void;
}

function postState(
  host: HostApi,
  id: string,
  status: CapabilityStatus,
  message?: string,
): void {
  host.postMessage({
    type: "capabilityState",
    id,
    status,
    ...(message ? { message } : {}),
  });
}

function createOutlineCapability(): Capability {
  let cancelled = false;
  let onFrame:
    | ((event: { changeKind: "position" | "full" }) => void)
    | undefined;

  return {
    id: "outline",
    async enable(ctx) {
      const { buildStructureOutline } = await (ctx.loadOutline ?? loadStage)();
      if (cancelled) return;

      /**
       * Whether an outline has been published for the structure now on screen.
       * `frame-rendered` fires on every trajectory step and the outline only
       * describes topology, so republishing per frame would ship the same tree
       * across the host channel (a network hop on Remote-SSH) once per played
       * frame.
       *
       * Staleness is decided by the pass's own `changeKind`, not by comparing
       * row counts here: an equal-count topology swap (same atoms, different
       * bonds) leaves the counts identical and would keep serving the old
       * tree. The engine already made that call in `applyPipeline`.
       */
      let hasPublished = false;

      const publish = (): void => {
        const frame = ctx.app.system.frame;
        if (!frame) {
          ctx.host.postMessage({
            type: "structureOutline",
            outline: { roots: [] },
          });
          hasPublished = false;
          return;
        }
        const outline = buildStructureOutline(frame);
        ctx.host.postMessage({ type: "structureOutline", outline });
        hasPublished = true;
      };

      onFrame = (event: { changeKind: "position" | "full" }) => {
        // Stage dispatches a snapshot, so removal can race this callback.
        if (cancelled) return;
        // A position-only pass moved atoms; the tree is unchanged.
        if (event.changeKind === "position" && hasPublished) return;
        publish();
      };
      ctx.app.events.on("frame-rendered", onFrame);
      publish();
    },
    disable(ctx) {
      cancelled = true;
      if (!onFrame) return;
      ctx.app.events.off("frame-rendered", onFrame);
      onFrame = undefined;
      ctx.host.postMessage({
        type: "structureOutline",
        outline: { roots: [] },
      });
    },
  };
}

const CATALOG: Record<CapabilityId, () => Capability> = {
  outline: createOutlineCapability,
  settings: () => ({ id: "settings" }),
};

export function createCapabilityRegistry(
  ctx: CapabilityContext,
): CapabilityRegistry {
  type Activation = {
    cap: Capability;
    task: Promise<void>;
    ready: boolean;
  };
  const active = new Map<string, Activation>();
  let disposed = false;

  async function activate(id: string, entry: Activation): Promise<void> {
    if (active.get(id) !== entry) return;
    try {
      postState(ctx.host, id, "loading");
      if (active.get(id) !== entry) return;
      await entry.cap.enable?.(ctx);
      if (active.get(id) !== entry) return;
      entry.ready = true;
      postState(ctx.host, id, "ready");
    } catch (error) {
      // An earlier import may settle after disable and a fresh enable.
      if (active.get(id) !== entry) return;
      active.delete(id);
      try {
        entry.cap.disable?.(ctx);
      } catch {
        // Preserve the activation failure if the host has gone away.
      }
      const text = error instanceof Error ? error.message : String(error);
      postState(ctx.host, id, "error", text);
    }
  }

  function disable(id: string): void {
    const entry = active.get(id);
    if (!entry) return;
    active.delete(id);
    entry.cap.disable?.(ctx);
    postState(ctx.host, id, "disabled");
  }

  return {
    async enable(id: string) {
      if (disposed) return;
      const current = active.get(id);
      if (current) return current.task;
      if (!Object.hasOwn(CATALOG, id)) {
        postState(ctx.host, id, "error", `Unknown capability: ${id}`);
        return;
      }
      // Install the shared task before calling the host or starting the import.
      const entry: Activation = {
        cap: CATALOG[id as CapabilityId](),
        task: Promise.resolve().then(() => activate(id, entry)),
        ready: false,
      };
      active.set(id, entry);
      return entry.task;
    },
    disable,
    isEnabled(id: string) {
      return active.get(id)?.ready ?? false;
    },
    dispose() {
      disposed = true;
      for (const id of active.keys()) {
        try {
          disable(id);
        } catch {
          // Keep detaching listeners even if the host is already closed.
        }
      }
    },
  };
}

export const DEFAULT_STAGE_CAPABILITIES: readonly CapabilityId[] = [
  "outline",
  "settings",
];
