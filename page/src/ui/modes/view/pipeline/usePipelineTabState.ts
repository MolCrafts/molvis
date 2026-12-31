import {
  CenterOfMassModifier,
  ClusterModifier,
  DataSource,
  ensureClusterModifier,
  isSelectionProducer,
  type Modifier,
  ModifierCapability,
  type Molvis,
  nextClusterSlot,
  type PipelineEntry,
  PipelineEvents,
  RadiusOfGyrationModifier,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { RESIZE_MAX_HEIGHT_RATIO, RESIZE_MIN_HEIGHT_PX } from "@/lib/layout";
import { modifierUsesLeftConfig } from "@/plugins";
import { useLeftShellOptional } from "@/ui/layout/LeftShellContext";
import { getSelectedAtomIndices } from "../modifiers/selectionUtils";
import { getDescendants } from "./tree_utils";

/** Default share of the pipeline column for the properties pane. */
const DEFAULT_PROPERTIES_RATIO = 0.5;
/**
 * Properties pane always keeps this fraction of the right panel — selected or
 * empty — so the inspector region never collapses to a 40px stub.
 */
const MIN_PROPERTIES_RATIO = 0.25;
/** Absolute floor (px) when the container is tiny. */
const MIN_PROPERTIES_HEIGHT = RESIZE_MIN_HEIGHT_PX;
/** Cap properties vs. list so the tree always keeps room. */
const MAX_PROPERTIES_RATIO = RESIZE_MAX_HEIGHT_RATIO;
/** List column keeps at least this much height (px). */
const MIN_LIST_HEIGHT = 120;

interface PendingDelete {
  modifier: PipelineEntry;
  descendants: PipelineEntry[];
}

interface PipelineState {
  entries: PipelineEntry[];
  selectedId: string | null;
  selectedModifier: PipelineEntry | undefined;
  /** Resolved px height for the properties pane (container-relative). */
  propertiesHeight: number;
  propertiesMaxHeight: number;
  isResizing: boolean;
  expandedIds: Set<string>;
  pendingDelete: PendingDelete | null;
  pipelineRunning: boolean;
  setSelectedId: (id: string | null) => void;
  /** Bind the pipeline column element so height adapts to the side rail. */
  setContainerEl: (el: HTMLElement | null) => void;
  /** Bind the properties pane so a drag can paint it without re-rendering. */
  setPropertiesEl: (el: HTMLElement | null) => void;
  startResizing: (event: React.PointerEvent) => void;
  resizePropertiesBy: (delta: number) => void;
  handleAddModifier: (factory: () => Modifier) => void;
  handleRemoveModifier: (id: string) => void;
  handleToggleModifier: (entry: PipelineEntry) => void;
  handleReorder: (fromId: string, toId: string) => void;
  handleToggleExpand: (id: string) => void;
  handleConfirmDelete: () => void;
  handleCancelDelete: () => void;
  refreshModifiers: () => void;
}

function clampPropertiesHeight(desired: number, containerH: number): number {
  if (containerH <= 0) {
    return MIN_PROPERTIES_HEIGHT;
  }
  const minByRatio = Math.floor(containerH * MIN_PROPERTIES_RATIO);
  const maxByRatio = Math.floor(containerH * MAX_PROPERTIES_RATIO);
  const maxByList = Math.max(minByRatio, containerH - MIN_LIST_HEIGHT);
  const maxH = Math.min(maxByRatio, maxByList);
  // Always ≥25% of the right panel (or px floor on short containers).
  const minH = Math.min(Math.max(minByRatio, MIN_PROPERTIES_HEIGHT), maxH);
  return Math.max(minH, Math.min(desired, maxH));
}

const ADD_COPY = {
  running: "Adding the pipeline step…",
  success: "Pipeline step added",
  error: "Could not add the pipeline step",
};

const REMOVE_COPY = {
  running: "Removing the pipeline step…",
  success: "Pipeline step removed",
  error: "Could not remove the pipeline step",
};

const UPDATE_COPY = {
  running: "Recomputing the pipeline…",
  success: "Pipeline updated",
  error: "Could not recompute the pipeline",
};

const REORDER_COPY = {
  running: "Reordering the pipeline…",
  success: "Pipeline reordered",
  error: "Could not reorder the pipeline",
};

/** Remove modifier `id` (and its children) as one undo step. */
function removeStep(app: Molvis, id: string): Promise<void> {
  return app.editPipeline(async (pipeline) => {
    pipeline.removeEntry(id);
    await app.applyPipeline({ fullRebuild: true });
  });
}

export function usePipelineTabState(app: Molvis | null): PipelineState {
  const { run, running: pipelineRunning } = usePipelineOperation();
  const leftShell = useLeftShellOptional();
  const [entries, setEntries] = useState<PipelineEntry[]>([]);
  const [selectedId, setSelectedIdState] = useState<string | null>(null);

  const setSelectedId = useCallback(
    (id: string | null) => {
      setSelectedIdState(id);
      if (!id || !app || !leftShell) return;
      const mod = app.modifierPipeline.getEntries().find((m) => m.id === id);
      if (mod && modifierUsesLeftConfig(mod)) {
        leftShell.openLeftForModifier(id);
      }
    },
    [app, leftShell],
  );
  /** Fraction of the pipeline column; converted to px via container height. */
  const [propertiesRatio, setPropertiesRatio] = useState(
    DEFAULT_PROPERTIES_RATIO,
  );
  const [containerHeight, setContainerHeight] = useState(0);
  const [containerEl, setContainerEl] = useState<HTMLElement | null>(null);
  /** Properties pane element, painted directly while a drag is in flight. */
  const propertiesElRef = useRef<HTMLElement | null>(null);
  /** Latest dragged height (px); committed to React state on pointer-up. */
  const dragHeightRef = useRef<number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(
    null,
  );

  useEffect(() => {
    if (!containerEl) {
      setContainerHeight(0);
      return;
    }
    const measure = () => {
      setContainerHeight(containerEl.getBoundingClientRect().height);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(containerEl);
    return () => ro.disconnect();
  }, [containerEl]);

  const refreshModifiers = useCallback(() => {
    if (!app) {
      setEntries([]);
      return;
    }
    const next = [...app.modifierPipeline.getEntries()];
    setEntries(next);
    // Keep ownership parents expanded so nested steps stay visible after
    // add/reorder without forcing the operator to re-open the tree.
    setExpandedIds((prev) => {
      const idsWithChildren = new Set<string>();
      for (const entry of next) {
        if (entry instanceof DataSource) continue;
        const owner = (entry as Modifier).sourceOwnerId;
        if (owner) idsWithChildren.add(owner);
      }
      if (idsWithChildren.size === 0) return prev;
      const merged = new Set(prev);
      let changed = false;
      for (const id of idsWithChildren) {
        if (!merged.has(id)) {
          merged.add(id);
          changed = true;
        }
      }
      return changed ? merged : prev;
    });
  }, [app]);

  useEffect(() => {
    if (!app) {
      return;
    }

    refreshModifiers();

    const pipeline = app.modifierPipeline;
    pipeline.on(PipelineEvents.ENTRY_ADDED, refreshModifiers);
    pipeline.on(PipelineEvents.ENTRY_REMOVED, refreshModifiers);
    pipeline.on(PipelineEvents.ENTRY_REORDERED, refreshModifiers);
    pipeline.on(PipelineEvents.MODIFIER_SCOPE_CHANGED, refreshModifiers);
    pipeline.on(PipelineEvents.MODIFIER_OWNER_CHANGED, refreshModifiers);
    pipeline.on(PipelineEvents.PIPELINE_CLEARED, refreshModifiers);
    pipeline.on(PipelineEvents.LAYOUT_RESTORED, refreshModifiers);

    return () => {
      pipeline.off(PipelineEvents.ENTRY_ADDED, refreshModifiers);
      pipeline.off(PipelineEvents.ENTRY_REMOVED, refreshModifiers);
      pipeline.off(PipelineEvents.ENTRY_REORDERED, refreshModifiers);
      pipeline.off(PipelineEvents.MODIFIER_SCOPE_CHANGED, refreshModifiers);
      pipeline.off(PipelineEvents.MODIFIER_OWNER_CHANGED, refreshModifiers);
      pipeline.off(PipelineEvents.PIPELINE_CLEARED, refreshModifiers);
      pipeline.off(PipelineEvents.LAYOUT_RESTORED, refreshModifiers);
    };
  }, [app, refreshModifiers]);

  useEffect(() => {
    if (!selectedId) {
      return;
    }
    if (!entries.some((modifier) => modifier.id === selectedId)) {
      setSelectedId(null);
    }
  }, [entries, selectedId, setSelectedId]);

  const { onPointerDown: startResizing, dragging: isResizing } = usePointerDrag(
    {
      onMove: (event) => {
        if (!containerEl) return;
        const rect = containerEl.getBoundingClientRect();
        if (rect.height <= 0) return;
        // Properties sit at the bottom of the column: height = bottom - cursor.
        const next = clampPropertiesHeight(
          rect.bottom - event.clientY,
          rect.height,
        );
        // Paint straight to the DOM instead of committing React state on every
        // pointer event. A state commit here re-renders PipelineTab, and with
        // it the whole unmemoized PipelineList (one SortableModifierItem +
        // dnd-kit useSortable per modifier) at pointer-event rate.
        dragHeightRef.current = next;
        const pane = propertiesElRef.current;
        if (pane) pane.style.height = `${next}px`;
      },
      onEnd: () => {
        const pending = dragHeightRef.current;
        dragHeightRef.current = null;
        if (pending === null || !containerEl) return;
        const rect = containerEl.getBoundingClientRect();
        if (rect.height > 0) setPropertiesRatio(pending / rect.height);
      },
    },
  );

  // A render triggered mid-drag (a pipeline event firing refreshModifiers,
  // say) would restore the stale `propertiesHeight` from JSX and make the
  // pane jump under the cursor. Re-apply the live drag height after every
  // render while a drag is in flight. No dep array on purpose.
  useEffect(() => {
    if (!isResizing) return;
    const pending = dragHeightRef.current;
    const pane = propertiesElRef.current;
    if (pending !== null && pane) {
      pane.style.height = `${pending}px`;
    }
  });

  const setPropertiesEl = useCallback((el: HTMLElement | null) => {
    propertiesElRef.current = el;
  }, []);

  const resizePropertiesBy = useCallback(
    (delta: number) => {
      if (containerHeight <= 0) return;
      setPropertiesRatio((ratio) => {
        const current = ratio * containerHeight;
        const next = clampPropertiesHeight(current + delta, containerHeight);
        return next / containerHeight;
      });
    },
    [containerHeight],
  );

  const handleToggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleAddModifier = useCallback(
    (factory: () => Modifier) => {
      if (!app || pipelineRunning) {
        return;
      }

      const pipeline = app.modifierPipeline;
      const modifier = factory();

      // Cluster: assign free slot so columns are cluster_1, cluster_2, …
      if (modifier instanceof ClusterModifier) {
        modifier.setSlot(nextClusterSlot(app));
      }
      // COM / Rg require upstream cluster_* — insert Cluster first.
      if (
        modifier instanceof CenterOfMassModifier ||
        modifier instanceof RadiusOfGyrationModifier
      ) {
        const cluster = ensureClusterModifier(app);
        if (!modifier.maskColumn) {
          (
            modifier as CenterOfMassModifier | RadiusOfGyrationModifier
          ).setMaskColumn(cluster.columnName);
        }
      }

      const consumesSelection = modifier.capabilities.has(
        ModifierCapability.ConsumesSelection,
      );

      // Bind consumers to the **active** selection region. Prefer active id;
      // fall back to latest producer only when nothing is active. Never
      // silently select-all. If live highlight exists without a region,
      // materialise it as a manual Select first.
      if (consumesSelection) {
        let scopeId = app.activeSelectionId;
        if (scopeId && !pipeline.modifiers().some((m) => m.id === scopeId)) {
          scopeId = null;
        }
        if (!scopeId) {
          const live = getSelectedAtomIndices(app);
          if (live.length > 0) {
            scopeId = app.createManualSelection(live, []);
          } else {
            const existingScope = [...pipeline.modifiers()]
              .reverse()
              .find((m) => isSelectionProducer(m));
            scopeId = existingScope?.id ?? null;
          }
        }
        if (scopeId) {
          modifier.selectionScopeId = scopeId;
          setExpandedIds((prev) => new Set([...prev, scopeId]));
        } else {
          app.events.emit("status-message", {
            text: "Select a region first",
            type: "warning",
          });
          return;
        }
      }

      // One undo step. The edit runs synchronously up to its first await,
      // so the step is in the list when it is selected below.
      const added = app.editPipeline(async (pipeline) => {
        pipeline.addModifier(modifier);
        // New selection producers become active so the result lights up.
        if (isSelectionProducer(modifier)) {
          app.activateSelection(modifier.id);
        }
        await app.applyPipeline({ fullRebuild: true });
      });
      setSelectedId(modifier.id);
      // setSelectedId already opens left config when applicable
      void run(() => added, ADD_COPY);
    },
    [app, pipelineRunning, run, setSelectedId],
  );

  const handleRemoveModifier = useCallback(
    (id: string) => {
      if (!app || pipelineRunning) {
        return;
      }
      const mod = entries.find((m) => m.id === id);
      if (!mod) {
        return;
      }

      const descendants = getDescendants(id, entries);
      if (descendants.length > 0) {
        setPendingDelete({ modifier: mod, descendants });
        return;
      }

      // DataSources need the lifecycle path (dispose WASM, re-derive
      // system trajectory). Plain entries go straight through pipeline.
      if (mod instanceof DataSource) {
        void run(() => app.removeDataSource(id), REMOVE_COPY);
      } else {
        void run(() => removeStep(app, id), REMOVE_COPY);
      }
      setSelectedIdState((prev) => (prev === id ? null : prev));
    },
    [app, entries, pipelineRunning, run],
  );

  const handleConfirmDelete = useCallback(() => {
    if (!app || !pendingDelete || pipelineRunning) {
      return;
    }
    const target = pendingDelete.modifier;
    if (target instanceof DataSource) {
      void run(() => app.removeDataSource(target.id), REMOVE_COPY);
    } else {
      void run(() => removeStep(app, target.id), REMOVE_COPY);
    }
    setSelectedId(null);
    setPendingDelete(null);
  }, [app, pendingDelete, pipelineRunning, run, setSelectedId]);

  const handleCancelDelete = useCallback(() => {
    setPendingDelete(null);
  }, []);

  const handleToggleModifier = useCallback(
    (modifier: PipelineEntry) => {
      if (pipelineRunning) return;
      const next = !modifier.enabled;
      if (!app) {
        modifier.enabled = next;
        setEntries((current) => [...current]);
        return;
      }
      // Optimistic UI: checkbox flips immediately. Visual layers only call
      // applyVisibility (instant); data entries still full-rebuild.
      const switched = app.setEntryEnabled(modifier, next);
      void run(() => switched, UPDATE_COPY);
      setEntries((current) => [...current]);
      // Enabling a source can disable its alternatives.
      const redraw = () => setEntries((current) => [...current]);
      switched.then(redraw, redraw);
    },
    [app, pipelineRunning, run],
  );

  const handleReorder = useCallback(
    (fromId: string, toId: string) => {
      if (!app || pipelineRunning) {
        return;
      }

      const oldIndex = entries.findIndex((modifier) => modifier.id === fromId);
      const newIndex = entries.findIndex((modifier) => modifier.id === toId);

      if (oldIndex < 0 || newIndex < 0) {
        return;
      }

      const activeModifier = entries[oldIndex];
      const overModifier = entries[newIndex];
      const activeIsSource = activeModifier instanceof DataSource;
      const overIsSource = overModifier instanceof DataSource;
      if (activeIsSource !== overIsSource) return;

      // The pipeline may refuse the move (a periodic-cell step dragged past
      // the step that ends the cell). An accepted move emits ENTRY_REORDERED,
      // which reloads the list in the pipeline's order; moving it here too
      // would move it twice, i.e. back.
      void run(
        () =>
          app.editPipeline(async (pipeline) => {
            if (!pipeline.reorderEntry(fromId, newIndex)) return false;
            await app.applyPipeline({ fullRebuild: true });
          }),
        REORDER_COPY,
      );
    },
    [app, entries, pipelineRunning, run],
  );

  const selectedModifier = useMemo(
    () => entries.find((modifier) => modifier.id === selectedId),
    [entries, selectedId],
  );

  const propertiesHeight = useMemo(() => {
    const desired = propertiesRatio * (containerHeight || 1);
    return clampPropertiesHeight(desired, containerHeight);
  }, [propertiesRatio, containerHeight]);

  const propertiesMaxHeight = useMemo(() => {
    if (containerHeight <= 0) return MIN_PROPERTIES_HEIGHT;
    const minByRatio = Math.floor(containerHeight * MIN_PROPERTIES_RATIO);
    return Math.max(
      minByRatio,
      Math.min(
        Math.floor(containerHeight * MAX_PROPERTIES_RATIO),
        containerHeight - MIN_LIST_HEIGHT,
      ),
    );
  }, [containerHeight]);

  return {
    entries,
    selectedId,
    selectedModifier,
    propertiesHeight,
    propertiesMaxHeight,
    isResizing,
    expandedIds,
    pendingDelete,
    pipelineRunning,
    setSelectedId,
    setContainerEl,
    setPropertiesEl,
    startResizing,
    resizePropertiesBy,
    handleAddModifier,
    handleRemoveModifier,
    handleToggleModifier,
    handleReorder,
    handleToggleExpand,
    handleConfirmDelete,
    handleCancelDelete,
    refreshModifiers,
  };
}
