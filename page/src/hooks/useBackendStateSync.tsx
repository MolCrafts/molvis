import {
  applyBackendState,
  type BackendStateSync,
  type Molvis,
} from "@molcrafts/molvis-stage";
import { useCallback, useEffect, useState } from "react";
import { sceneHasLoadedData } from "@/components/file-load-confirm-dialog";
import { reportStatus } from "@/lib/status-report";

/**
 * Track ``backend-state-sync`` events from a fresh WS handshake.
 *
 * A blank canvas is applied silently. The controller connection is a list
 * row, not a scene, so it does not count. A canvas that already has a
 * structure or a modifier asks before it is replaced. A read-only preview
 * keeps the canvas and does not ask.
 *
 * Tips go to the bottom status bar.
 */
export interface BackendStateSyncFeedback {
  phase: "running" | "success" | "error";
  message: string;
  detail?: string;
}

export interface UseBackendStateSyncResult {
  pending: BackendStateSync | null;
  /** Dialog-only apply progress/error while a conflict prompt is open. */
  feedback: BackendStateSyncFeedback | null;
  applyBackend(): Promise<void>;
  keepLocal(): void;
}

function isLocalEffectivelyEmpty(app: Molvis): boolean {
  // getEntries() includes the Session row added on connect. Counting that
  // row made every handshake look like a conflict with a blank canvas.
  return (
    app.modifierPipeline.modifiers().length === 0 && !sceneHasLoadedData(app)
  );
}

function hasIncomingState(state: BackendStateSync): boolean {
  return state.frames.length > 0 || state.pipeline.length > 0;
}

export interface UseBackendStateSyncOptions {
  /** Read-only preview: never prompt; keep a non-empty canvas. */
  readonly?: boolean;
}

export function useBackendStateSync(
  app: Molvis | null,
  options: UseBackendStateSyncOptions = {},
): UseBackendStateSyncResult {
  const readonly = options.readonly === true;
  const [pending, setPending] = useState<BackendStateSync | null>(null);
  const [feedback, setFeedback] = useState<BackendStateSyncFeedback | null>(
    null,
  );

  useEffect(() => {
    if (!app) {
      setPending(null);
      setFeedback(null);
      return;
    }

    const handle = async (state: BackendStateSync) => {
      if (!hasIncomingState(state)) {
        setPending(null);
        setFeedback(null);
        return;
      }
      if (isLocalEffectivelyEmpty(app)) {
        reportStatus("Loading scene…");
        try {
          await applyBackendState(app, state);
          reportStatus("Scene loaded", "success");
          setFeedback(null);
        } catch (err) {
          console.error("[molvis] auto-apply backend state failed:", err);
          setPending(state);
          const detail = err instanceof Error ? err.message : String(err);
          reportStatus("");
          setFeedback({
            phase: "error",
            message: "Could not load the scene",
            detail,
          });
        }
        return;
      }
      if (readonly) {
        setPending(null);
        setFeedback(null);
        return;
      }
      setPending(state);
      setFeedback(null);
    };

    const off = app.events.on("backend-state-sync", (state) => {
      void handle(state);
    });
    return off;
  }, [app, readonly]);

  const applyBackend = useCallback(async () => {
    if (!app || !pending) return;
    const running: BackendStateSyncFeedback = {
      phase: "running",
      message: "Replacing scene…",
    };
    setFeedback(running);
    try {
      await applyBackendState(app, pending);
      setPending(null);
      setFeedback(null);
      reportStatus("Scene replaced", "success");
    } catch (err) {
      console.error("[molvis] apply backend state failed:", err);
      const detail = err instanceof Error ? err.message : String(err);
      const next: BackendStateSyncFeedback = {
        phase: "error",
        message: "Could not load the scene",
        detail,
      };
      setFeedback(next);
    }
  }, [app, pending]);

  const keepLocal = useCallback(() => {
    setPending(null);
    setFeedback(null);
  }, []);

  return {
    pending,
    feedback,
    applyBackend,
    keepLocal,
  };
}
