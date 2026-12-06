import { arrayMove } from "@dnd-kit/sortable";
import {
  Button,
  Caption1Strong,
  Checkbox,
  Input,
  makeStyles,
  mergeClasses,
  shorthands,
  ToggleButton,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  CheckmarkRegular,
  CodeRegular,
  DeleteRegular,
  LassoRegular,
} from "@fluentui/react-icons";
import {
  ExpressionSelectionModifier,
  isSelectionProducer,
  type Modifier,
  type Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { PipelineSortContext } from "@/components/viewer/PipelineSortContext";
import {
  SortablePipelineRow,
  usePipelineRowStyles,
} from "@/components/viewer/SortablePipelineRow";

import { DataInspectorPanel } from "@/ui/layout/DataInspectorPanel";

import { useSelectionSnapshot } from "./useSelectionSnapshot";

const useStyles = makeStyles({
  heading: {
    height: "36px",
    display: "flex",
    alignItems: "center",
    paddingInline: tokens.spacingHorizontalS,
  },
  title: {
    flex: 1,
    paddingLeft: tokens.spacingHorizontalS,
  },
  row: {
    position: "relative",
    display: "flex",
    minHeight: "24px",
    minWidth: "0px",
    WebkitUserSelect: "none",
    userSelect: "none",
    alignItems: "center",
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalSNudge,
    transitionTimingFunction: tokens.curveEasyEase,
    transitionDuration: tokens.durationFast,
  },
  surface2: {
    backgroundColor: tokens.colorNeutralBackground1,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  truncated: {
    display: "block",
    minWidth: "0px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  fieldset: {
    display: "flex",
    height: "100%",
    minWidth: "0px",
    flexDirection: "column",
  },
  column: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
  },
  scrollArea: {
    flex: "0 1 50%",
    minHeight: "36px",
    overflowY: "auto",
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },

  row5: {
    marginTop: tokens.spacingVerticalSNudge,
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  input: {
    height: "24px",
    minWidth: "0px",
    flex: "1",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  button5: { flexShrink: "0" },
  ul: {
    overflow: "hidden",
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
  li: { margin: 0, padding: 0 },

  column2: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
});

interface SelectPanelProps {
  app: Molvis | null;
}

interface SelectionItem {
  id: string;
  title: string;
  subtitle: string;
  atomCount: number;
  enabled: boolean;
}

const EXPRESSION_COPY = {
  running: "Evaluating the selection expression…",
  success: "Expression selection added",
  error: "Could not evaluate the selection expression",
};

const REORDER_COPY = {
  running: "Reordering selections…",
  success: "Selections reordered",
  error: "Could not reorder selections",
};

function producerLabel(
  mod: Modifier,
  atomCount: number,
): { title: string; subtitle: string } {
  const title =
    (mod as { selectionName?: string }).selectionName || mod.name || mod.id;
  if (atomCount > 0) {
    return { title, subtitle: `${atomCount} atoms` };
  }
  if (mod instanceof ExpressionSelectionModifier) {
    return {
      title,
      subtitle: mod.expression?.trim() || "empty expression",
    };
  }
  const summary = (mod as { selectionSummary?: string }).selectionSummary;
  if (summary && summary !== "empty") {
    return { title, subtitle: summary };
  }
  return { title, subtitle: "empty" };
}

/** Pipeline-style sortable row: hover grip · checkbox · title/subtitle. */
function SortableSelectionRow({
  busy,
  item,
  selected,
  onSelect,
  onRemove,
  onToggle,
}: {
  item: SelectionItem;
  busy: boolean;
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
  onToggle: () => void;
}) {
  const styles = useStyles();

  const row = usePipelineRowStyles();
  return (
    <SortablePipelineRow
      id={item.id}
      busy={busy}
      title={item.title}
      selected={selected}
      className={mergeClasses(styles.row, !selected && styles.surface2)}
    >
      <div className={row.body}>
        <span className={row.indent} aria-hidden />
        <div
          className={row.check}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Checkbox
            aria-label={`${item.title} enabled`}
            disabled={busy}
            checked={item.enabled}
            onClick={(event) => event.stopPropagation()}
            onChange={() => onToggle()}
          />
        </div>

        <Button
          className={row.summary}
          disabledFocusable={busy}
          onClick={(event) => {
            event.stopPropagation();
            onSelect();
          }}
          aria-current={selected ? "true" : undefined}
          appearance="subtle"
          size="small"
        >
          <span
            className={mergeClasses(
              styles.truncated,
              selected && row.selectedText,
              item.enabled ? row.enabled : row.disabled,
            )}
            title={item.title}
          >
            {item.title}
          </span>
          <span
            className={mergeClasses(
              row.detail,
              item.enabled ? row.detailEnabled : row.detailDisabled,
            )}
            title={item.subtitle}
          >
            {item.subtitle}
          </span>
        </Button>
      </div>
      {selected && (
        <Tooltip content="Remove selection" relationship="label">
          <Button
            icon={<DeleteRegular />}
            disabled={busy}
            onClick={onRemove}
            appearance="subtle"
            size="small"
          />
        </Tooltip>
      )}
    </SortablePipelineRow>
  );
}

/**
 * Select mode right panel: Fence / Expression tools + pipeline-style
 * multi-region list (drag reorder, enable checkbox, active row = highlight).
 */
export const SelectPanel: React.FC<SelectPanelProps> = ({ app }) => {
  const styles = useStyles();

  const { run, running } = usePipelineOperation();
  const [expression, setExpression] = useState("");
  const expressionTrigger = useRef<HTMLButtonElement>(null);
  const focusExpression = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
  }, []);
  const [expressionOpen, setExpressionOpen] = useState(false);
  const [fenceActive, setFenceActive] = useState(false);
  const [selectionItems, setSelectionItems] = useState<SelectionItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const snapshot = useSelectionSnapshot(app);

  useEffect(() => {
    if (!app) return;
    const unsub = app.events.on("fence-select-change", (active: boolean) =>
      setFenceActive(active),
    );
    return unsub;
  }, [app]);

  const refreshSelectionItems = useCallback(() => {
    if (!app) {
      setSelectionItems([]);
      return;
    }
    const selSet = app.selectionSet;
    const active = app.activeSelectionId;
    const liveCount = app.primary.selection.getSelectedAtomIds().size;
    const items: SelectionItem[] = [];
    for (const mod of app.modifierPipeline.modifiers()) {
      if (!isSelectionProducer(mod)) continue;
      const mask = selSet.get(mod.id);
      let atomCount = mask?.count() ?? 0;
      const src = (mod as { selectionSource?: unknown }).selectionSource;
      if (Array.isArray(src) && src.length > atomCount) {
        atomCount = src.length;
      }
      if (mod.id === active && liveCount > atomCount) {
        atomCount = liveCount;
      }
      const { title, subtitle } = producerLabel(mod, atomCount);
      items.push({
        id: mod.id,
        title,
        subtitle,
        atomCount,
        enabled: mod.enabled,
      });
    }
    setSelectionItems(items);
    setActiveId(active);
  }, [app]);

  useEffect(() => {
    if (!app) return;
    setActiveId(app.activeSelectionId);
    const unsubActive = app.events.on("active-selection-change", ({ id }) => {
      setActiveId(id);
      refreshSelectionItems();
    });
    const unsubLive = app.primary.selection.on(
      "selection-change",
      refreshSelectionItems,
    );
    return () => {
      unsubActive();
      unsubLive();
    };
  }, [app, refreshSelectionItems]);

  useEffect(() => {
    if (!app) return;
    refreshSelectionItems();
    const p = app.modifierPipeline;
    p.on("computed", refreshSelectionItems);
    p.on("entry-added", refreshSelectionItems);
    p.on("entry-removed", refreshSelectionItems);
    p.on("entry-reordered", refreshSelectionItems);
    p.on("layout-restored", refreshSelectionItems);
    return () => {
      p.off("computed", refreshSelectionItems);
      p.off("entry-added", refreshSelectionItems);
      p.off("entry-removed", refreshSelectionItems);
      p.off("entry-reordered", refreshSelectionItems);
      p.off("layout-restored", refreshSelectionItems);
    };
  }, [app, refreshSelectionItems]);

  const handleActivate = useCallback(
    (id: string) => {
      app?.activateSelection(id);
    },
    [app],
  );

  const handleToggle = useCallback(
    (id: string) => {
      if (!app) return;
      const entry = app.modifierPipeline.getEntries().find((e) => e.id === id);
      if (!entry) return;
      void app.setEntryEnabled(entry, !entry.enabled);
    },
    [app],
  );

  const handleReorder = useCallback(
    (fromId: string, toId: string) => {
      if (!app || running) return;

      const oldIndex = selectionItems.findIndex((i) => i.id === fromId);
      const newIndex = selectionItems.findIndex((i) => i.id === toId);
      if (oldIndex < 0 || newIndex < 0) return;

      // Map producer-list index → full pipeline entry index of the drop target.
      const entries = app.modifierPipeline.getEntries();
      const overFullIndex = entries.findIndex((e) => e.id === toId);
      if (overFullIndex < 0) return;

      setSelectionItems((current) => arrayMove(current, oldIndex, newIndex));
      void run(
        () =>
          app.editPipeline(async (pipeline) => {
            if (!pipeline.reorderEntry(String(fromId), overFullIndex)) {
              return false;
            }
            await app.applyPipeline({ fullRebuild: true });
          }),
        REORDER_COPY,
      );
    },
    [app, running, selectionItems, run],
  );

  const handleExpressionSelect = useCallback(() => {
    if (!app || running || !expression.trim()) return;
    const modifier = new ExpressionSelectionModifier(
      `expr-${Date.now().toString(36)}`,
      expression.trim(),
    );
    expressionTrigger.current?.focus();
    setExpressionOpen(false);
    setExpression("");
    void run(
      () =>
        app.editPipeline(async (pipeline) => {
          if (!pipeline.modifiers().some((item) => item.id === modifier.id)) {
            pipeline.addModifier(modifier);
          }
          app.activateSelection(modifier.id);
          await app.applyPipeline({ fullRebuild: true });
        }),
      EXPRESSION_COPY,
    ).then((result) => {
      if (!result.ok) setExpression((draft) => draft || expression);
    });
  }, [app, expression, run, running]);

  const toggleFence = useCallback(() => {
    if (!app) return;
    if (fenceActive) app.exitFenceSelect();
    else app.enterFenceSelect();
  }, [app, fenceActive]);

  const selectedAtomIdsSet = useMemo(
    () => new Set(snapshot.atomIds),
    [snapshot.atomIds],
  );

  const hasSelection = snapshot.atomCount > 0 || snapshot.bondCount > 0;
  const canApplyExpression = expression.trim().length > 0;
  const itemIds = useMemo(
    () => selectionItems.map((i) => i.id),
    [selectionItems],
  );

  return (
    <fieldset
      disabled={!app}
      aria-busy={running}
      aria-label="Select tools"
      className={styles.fieldset}
    >
      <div className={styles.column}>
        <div className={styles.scrollArea}>
          <div
            className={styles.heading}
            role="toolbar"
            aria-label="Selection tools"
          >
            <Caption1Strong as="h3" className={styles.title}>
              Selections
            </Caption1Strong>
            <Tooltip
              content={fenceActive ? "Cancel fence" : "Fence select on canvas"}
              positioning="below-end"
              relationship="label"
            >
              <ToggleButton
                size="small"
                appearance="subtle"
                disabled={running}
                checked={fenceActive}
                onClick={toggleFence}
                icon={<LassoRegular />}
              />
            </Tooltip>
            <Tooltip
              content="Expression selection"
              positioning="below-end"
              relationship="label"
            >
              <ToggleButton
                ref={expressionTrigger}
                size="small"
                appearance="subtle"
                aria-expanded={expressionOpen}
                checked={expressionOpen}
                onClick={() => setExpressionOpen((v) => !v)}
                icon={<CodeRegular />}
              />
            </Tooltip>
            <Tooltip
              content="New selection"
              positioning="below-end"
              relationship="label"
            >
              <Button
                icon={<AddRegular />}
                disabled={running}
                onClick={() => {
                  app?.createManualSelection();
                }}
                appearance="subtle"
                size="small"
              />
            </Tooltip>
          </div>
          {expressionOpen && (
            <form
              className={styles.row5}
              onSubmit={(event) => {
                event.preventDefault();
                handleExpressionSelect();
              }}
            >
              <Input
                appearance="underline"
                ref={focusExpression}
                id="select-expression"
                aria-label="Selection expression"
                className={styles.input}
                placeholder="within 5 of (res_name LIG)"
                value={expression}
                onChange={(e) => setExpression(e.target.value)}
              />
              <Tooltip content="Apply expression" relationship="label">
                <Button
                  icon={<CheckmarkRegular />}
                  className={styles.button5}
                  disabled={running || !canApplyExpression}
                  type="submit"
                  appearance="subtle"
                  size="small"
                />
              </Tooltip>
            </form>
          )}
          {selectionItems.length === 0 ? (
            <PanelEmpty>No selections</PanelEmpty>
          ) : (
            <PipelineSortContext onReorder={handleReorder} items={itemIds}>
              <ul className={styles.ul} aria-label="Selection regions">
                {selectionItems.map((item) => (
                  <li key={item.id} className={styles.li}>
                    <SortableSelectionRow
                      busy={running}
                      item={item}
                      selected={item.id === activeId}
                      onSelect={() => handleActivate(item.id)}
                      onRemove={() => app?.removeActiveSelection()}
                      onToggle={() => handleToggle(item.id)}
                    />
                  </li>
                ))}
              </ul>
            </PipelineSortContext>
          )}
        </div>

        {selectionItems.length > 0 ? (
          <section
            aria-label="Selected atoms and bonds"
            className={styles.column2}
          >
            {hasSelection ? (
              <DataInspectorPanel
                app={app}
                filterAtomIds={selectedAtomIdsSet}
              />
            ) : (
              <PanelEmpty>Empty region</PanelEmpty>
            )}
          </section>
        ) : null}
      </div>
    </fieldset>
  );
};
