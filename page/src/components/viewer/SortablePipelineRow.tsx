import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Button,
  makeStyles,
  mergeClasses,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ReOrderDotsVerticalRegular } from "@fluentui/react-icons";
import type { ReactNode } from "react";

export const usePipelineRowStyles = makeStyles({
  selected: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
  },
  unselected: {
    "&:not(:hover):not(:focus-within) > button:last-child": { opacity: 0 },
  },
  dragging: { opacity: "0.6" },
  grip: {
    flex: "0 0 1.5rem",
    minWidth: 0,
    height: "24px",
    display: "flex",
    cursor: "grab",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    color: tokens.colorNeutralForeground3,
    ":active": { cursor: "grabbing" },
  },
  gripIcon: { height: "14px", width: "14px" },
  body: {
    display: "flex",
    minWidth: "0px",
    flex: "1",
    alignItems: "center",
    gap: tokens.spacingHorizontalSNudge,
  },
  indent: { height: "20px", width: "16px", flexShrink: "0" },
  check: {
    display: "flex",
    flexShrink: "0",
    alignItems: "center",
    justifyContent: "center",
  },
  summary: {
    height: "auto",
    minHeight: "24px",
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    minWidth: "0px",
    flex: "1",
    flexDirection: "column",
    alignItems: "stretch",
    backgroundColor: "transparent",
    padding: 0,
    textAlign: "left",
    fontWeight: tokens.fontWeightRegular,
    ":hover": { backgroundColor: "transparent" },
  },
  selectedText: { fontWeight: tokens.fontWeightMedium },
  enabled: { color: tokens.colorNeutralForeground1 },
  disabled: {
    color: tokens.colorNeutralForeground3,
    textDecorationLine: "line-through",
    textDecorationThickness: "1px",
  },
  detail: {
    marginTop: tokens.spacingVerticalXXS,
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1",
  },
  detailEnabled: { color: tokens.colorNeutralForeground2 },
  detailDisabled: {
    color: `color-mix(in oklab, ${tokens.colorNeutralForeground3} 70%, transparent)`,
  },
});

export function SortablePipelineRow({
  id,
  title,
  busy,
  selected,
  className,
  children,
}: {
  id: string;
  title: string;
  busy: boolean;
  selected: boolean;
  className: string;
  children: ReactNode;
}) {
  const styles = usePipelineRowStyles();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id,
    disabled: busy,
    transition: { duration: 150, easing: "cubic-bezier(0.2, 0, 0, 1)" },
  });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 10 : 0,
      }}
      className={mergeClasses(
        className,
        selected ? styles.selected : styles.unselected,
        isDragging && styles.dragging,
      )}
    >
      {children}
      <Tooltip
        positioning="before"
        content={`Reorder ${title}`}
        relationship="label"
      >
        <Button
          ref={setActivatorNodeRef}
          disabledFocusable={busy}
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${title}`}
          className={styles.grip}
          onClick={(event) => event.stopPropagation()}
          appearance="subtle"
          size="small"
          icon={<ReOrderDotsVerticalRegular className={styles.gripIcon} />}
        />
      </Tooltip>
    </div>
  );
}
