import {
  Button,
  Checkbox,
  makeStyles,
  mergeClasses,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  ChevronDownRegular,
  ChevronRightRegular,
  DeleteRegular,
} from "@fluentui/react-icons";
import {
  DataSource,
  ExpressionSelectionModifier,
  FileDataSource,
  MemoryDataSource,
  type Modifier,
  ModifierCapability,
  type PipelineEntry,
  SelectModifier,
  Session,
  StreamDataSource,
} from "@molcrafts/molvis-stage";
import {
  SortablePipelineRow,
  usePipelineRowStyles,
} from "@/components/viewer/SortablePipelineRow";

import { modifierMenuLabel } from "./pipeline_menu";

const useStyles = makeStyles({
  row: {
    position: "relative",
    display: "flex",
    minWidth: "0px",
    WebkitUserSelect: "none",
    userSelect: "none",
    transitionTimingFunction: tokens.curveEasyEase,
    transitionDuration: tokens.durationFast,
  },
  content: {
    minHeight: "32px",
    alignItems: "center",
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXXS,
  },
  content2: {
    minHeight: "24px",
    alignItems: "center",
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXXS,
  },
  surface: {
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 35%, transparent)`,
  },
  surface2: { backgroundColor: tokens.colorNeutralBackground1 },
  content3: {
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 50%, transparent)`,
    },
  },
  content4: {
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  overlay2: {
    pointerEvents: "none",
    position: "absolute",
    insetBlock: "0px",
    left: "0px",
    zIndex: "1",
    width: "2px",
    backgroundColor: tokens.colorBrandStroke2,
  },
  overlay3: {
    pointerEvents: "none",
    position: "absolute",
    width: "1px",
    backgroundColor: tokens.colorNeutralStroke2,
  },
  content6: { top: "0px", height: "50%" },
  content7: { insetBlock: "0px" },
  content8: { top: "0px", bottom: "0px" },
  overlay4: {
    pointerEvents: "none",
    position: "absolute",
    top: "50%",
    height: "1px",
    width: "10px",
    backgroundColor: tokens.colorNeutralStroke2,
  },
  row3: {
    display: "flex",
    flexShrink: "0",
    alignItems: "center",
    gap: tokens.spacingHorizontalXXS,
  },
  button4: { width: "24px", height: "24px" },
  button6: { paddingBlock: tokens.spacingVerticalXXS },
  row5: {
    display: "flex",
    minWidth: "0px",
    alignItems: "center",
    gap: tokens.spacingHorizontalSNudge,
    lineHeight: "1.4",
  },
  truncated: {
    minWidth: "0px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  label: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightSemibold,
  },
  content10: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
});

interface SortableModifierItemProps {
  busy: boolean;
  modifier: PipelineEntry;
  selected: boolean;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  /** First among siblings under the same parent (branch rail). */
  isFirstSibling?: boolean;
  /** Last among siblings under the same parent (branch rail). */
  isLastSibling?: boolean;
  onRemove: () => void;
  onSelect: () => void;
  onToggle: () => void;
  onToggleExpand: () => void;
}

interface DisplayInfo {
  title: string;
  /** Secondary meta — multi-frame count, stream, selection summary, … */
  subtitle?: string;
}

function getDisplayInfo(modifier: PipelineEntry): DisplayInfo {
  // List primary line = type name; filename is subtitle when present.
  if (modifier instanceof FileDataSource) {
    const frames =
      modifier.frameCount > 1 ? `${modifier.frameCount} frames` : "";
    const subtitle = [modifier.filename, frames].filter(Boolean).join(" · ");
    return { title: modifier.name, subtitle: subtitle || undefined };
  }
  if (modifier instanceof StreamDataSource) {
    return {
      title: modifier.name,
      subtitle: modifier.filename || "stream",
    };
  }
  if (modifier instanceof MemoryDataSource) {
    return {
      title: modifier.name,
      subtitle: modifier.filename || undefined,
    };
  }
  if (modifier instanceof Session) {
    return {
      title: "Session",
      subtitle: modifier.address || undefined,
    };
  }
  if (modifier instanceof SelectModifier) {
    return {
      title: modifierMenuLabel(modifier.name || modifier.id),
      subtitle: modifier.selectionSummary || undefined,
    };
  }
  if (modifier instanceof ExpressionSelectionModifier) {
    return {
      title:
        modifier.selectionName ||
        modifierMenuLabel(modifier.name || modifier.id),
      subtitle: modifier.expression || "empty expression",
    };
  }
  return { title: modifierMenuLabel(modifier.name) };
}

function hasSelectionScope(entry: PipelineEntry): boolean {
  if (entry instanceof DataSource || entry instanceof Session) return false;
  const modifier = entry as Modifier;
  return (
    modifier.capabilities.has(ModifierCapability.ProducesSelection) ||
    modifier.selectionScopeId !== null
  );
}

/**
 * Pipeline row: expand + enable checkbox + label.
 * Type glyphs are omitted — hierarchy comes from source band vs step band.
 * The grip and expand action have separate hit areas.
 */
export function SortableModifierItem({
  busy,
  modifier,
  selected,
  depth,
  hasChildren,
  isExpanded,
  isFirstSibling = false,
  isLastSibling = false,
  onSelect,
  onRemove,
  onToggle,
  onToggleExpand,
}: SortableModifierItemProps) {
  const styles = useStyles();

  const row = usePipelineRowStyles();
  const isSource =
    modifier instanceof DataSource || modifier instanceof Session;
  const dimmed = !modifier.enabled;
  const showScopeRail = hasSelectionScope(modifier);
  const { title, subtitle } = getDisplayInfo(modifier);
  const nested = depth > 0;
  const branchLeft = `calc(1.5rem + ${18 + (depth - 1) * 12}px)`;

  return (
    <SortablePipelineRow
      id={modifier.id}
      busy={busy}
      title={title}
      selected={selected}
      className={mergeClasses(
        styles.row,
        isSource ? styles.content : styles.content2,
        !selected && (isSource ? styles.surface : styles.surface2),
        !selected && (isSource ? styles.content3 : styles.content4),
      )}
    >
      {!selected && showScopeRail && <span className={styles.overlay2} />}

      {nested && (
        <>
          <span
            aria-hidden
            className={mergeClasses(
              styles.overlay3,
              isLastSibling ? styles.content6 : styles.content7,
              isFirstSibling && !isLastSibling && styles.content8,
            )}
            style={{ left: branchLeft }}
          />
          <span
            aria-hidden
            className={styles.overlay4}
            style={{ left: branchLeft }}
          />
        </>
      )}

      <div
        className={row.body}
        style={nested ? { paddingLeft: 12 + depth * 12 } : undefined}
      >
        {/* Chevron + checkbox as one tight control cluster. */}
        <div className={styles.row3}>
          {hasChildren ? (
            <Tooltip
              content={isExpanded ? "Collapse" : "Expand"}
              relationship="label"
            >
              <Button
                className={styles.button4}
                icon={
                  isExpanded ? <ChevronDownRegular /> : <ChevronRightRegular />
                }
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleExpand();
                }}
                onPointerDown={(event) => event.stopPropagation()}
                aria-expanded={isExpanded}
                appearance="subtle"
                size="small"
              />
            </Tooltip>
          ) : (
            <span className={row.indent} aria-hidden />
          )}

          <div
            className={row.check}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <Checkbox
              aria-label={`${title} enabled`}
              disabled={busy}
              checked={modifier.enabled}
              onClick={(event) => event.stopPropagation()}
              onChange={() => onToggle()}
            />
          </div>
        </div>

        <Button
          className={mergeClasses(row.summary, isSource && styles.button6)}
          onClick={(event) => {
            event.stopPropagation();
            onSelect();
          }}
          appearance="subtle"
          size="small"
        >
          <span className={styles.row5}>
            <span
              className={mergeClasses(
                styles.truncated,
                isSource ? styles.label : styles.content10,
                selected && !isSource && row.selectedText,
                dimmed ? row.disabled : row.enabled,
              )}
            >
              {title}
            </span>
          </span>
          {subtitle ? (
            <span
              className={mergeClasses(
                row.detail,
                dimmed ? row.detailDisabled : row.detailEnabled,
              )}
            >
              {subtitle}
            </span>
          ) : null}
        </Button>
      </div>
      {selected && (
        <Tooltip content="Remove selected modifier" relationship="label">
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
