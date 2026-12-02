import {
  Button,
  Input,
  makeStyles,
  mergeClasses,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Spinner,
  shorthands,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, SearchRegular } from "@fluentui/react-icons";
import type { LoadMode } from "@molcrafts/molvis-stage/io";
import { useMemo, useRef, useState } from "react";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";

import {
  type AvailableModifier,
  buildPipelineAddItems,
  filterPipelineAddItems,
  groupPipelineAddItems,
  type PipelineAddItem,
} from "./pipeline_menu";

const useStyles = makeStyles({
  popoverSurface: { width: "16rem", padding: tokens.spacingHorizontalXS },
  content: {
    position: "relative",
    paddingInline: tokens.spacingHorizontalXS,
    paddingBottom: tokens.spacingVerticalXS,
    paddingTop: tokens.spacingVerticalXXS,
  },
  search: {
    pointerEvents: "none",
    position: "absolute",
    left: "12px",
    top: "50%",
    height: "12px",
    width: "12px",
    transform: "translateY(-50%)",
    color: tokens.colorNeutralForeground2,
  },
  input: {
    height: "24px",
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("0px"),
    backgroundColor: "transparent",
    paddingLeft: "28px",
    paddingRight: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    boxShadow: "none",
    ":focus-visible": {},
  },
  surface: {
    marginInline: tokens.spacingHorizontalXS,
    marginBottom: tokens.spacingVerticalXS,
    height: "1px",
    backgroundColor: tokens.colorNeutralStroke2,
  },
  scrollArea: { overflow: "auto", height: "min(20rem, 50vh)" },
  content2: { padding: tokens.spacingHorizontalXXS },

  content3: { marginBottom: tokens.spacingVerticalXXS },
  text2: {
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  button: {
    display: "grid",
    height: "24px",
    width: "100%",
    minHeight: "24px",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    paddingInline: tokens.spacingHorizontalS,
    textAlign: "left",
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightRegular,
  },
  button2: { gridTemplateColumns: "1.25rem minmax(0,1fr) auto" },
  button3: { cursor: "default", opacity: "0.4" },
  button4: {
    ":hover": {
      backgroundColor: tokens.colorBrandForeground1,
      color: tokens.colorNeutralForegroundOnBrand,
    },
    ":focus-visible": {
      backgroundColor: tokens.colorBrandForeground1,
      color: tokens.colorNeutralForegroundOnBrand,
    },
  },
  content4: {
    textAlign: "center",
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1",
  },
  truncated: {
    minWidth: "0px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  text3: {
    justifySelf: "flex-end",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: "inherit",
  },
});

interface PipelineAddMenuProps {
  busy: boolean;
  modifiers: readonly AvailableModifier[];
  hasSources: boolean;
  wrapEnabled: boolean;
  onOpenFile: (mode: LoadMode) => void;
  onStream: () => void;
  onAddModifier: (name: string) => void;
  onToggleWrap: (enabled: boolean) => void;
}

/**
 * Compact searchable add catalog — same row density as the canvas context
 * menu (28px rows, accent hover, check · label track). Nested flyouts are
 * replaced by one list with a search field so Wrap PBC is type-reachable.
 */
export function PipelineAddMenu({
  busy,
  modifiers,
  hasSources,
  wrapEnabled,
  onOpenFile,
  onStream,
  onAddModifier,
  onToggleWrap,
}: PipelineAddMenuProps) {
  const styles = useStyles();

  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const items = useMemo(
    () => buildPipelineAddItems({ modifiers, hasSources, wrapEnabled }),
    [modifiers, hasSources, wrapEnabled],
  );
  const filtered = useMemo(
    () => filterPipelineAddItems(items, query),
    [items, query],
  );
  const sections = useMemo(() => groupPipelineAddItems(filtered), [filtered]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const activate = (item: PipelineAddItem) => {
    if (busy || item.disabled) return;
    triggerRef.current?.focus();
    switch (item.kind) {
      case "open":
        onOpenFile("replace");
        break;
      case "add-source":
        onOpenFile("augment");
        break;
      case "extend":
        onOpenFile("extend");
        break;
      case "stream":
        onStream();
        break;
      case "modifier":
        if (item.modifierName) onAddModifier(item.modifierName);
        break;
      case "wrap":
        onToggleWrap(!wrapEnabled);
        break;
    }
    close();
  };

  const firstEnabled = filtered.find((item) => !item.disabled);

  return (
    <Popover
      open={open}
      onOpenChange={(_, { open: next }) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <Tooltip content="Add source or modifier" relationship="label">
        <PopoverTrigger disableButtonEnhancement>
          <Button
            ref={triggerRef}
            aria-expanded={open}
            aria-haspopup="menu"
            appearance="subtle"
            size="small"
            icon={<AddRegular />}
          />
        </PopoverTrigger>
      </Tooltip>
      <PopoverSurface className={styles.popoverSurface}>
        <div className={styles.content}>
          <SearchRegular className={styles.search} />
          <Input
            appearance="underline"
            data-pipeline-add-search
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search…"
            aria-label="Search pipeline menu"
            className={styles.input}
            onKeyDown={(event) => {
              if (event.key === "Enter" && query.trim() && firstEnabled) {
                event.preventDefault();
                activate(firstEnabled);
              }
            }}
          />
        </div>
        <div className={styles.surface} />
        <div className={styles.scrollArea}>
          {busy ? (
            <Spinner size="tiny" label="Updating pipeline" />
          ) : (
            <div
              role="menu"
              aria-label="Pipeline add menu"
              className={styles.content2}
            >
              {sections.length === 0 && (
                <PanelEmpty onClear={() => setQuery("")}>
                  No matches for “{query.trim()}”.
                </PanelEmpty>
              )}
              {sections.map(({ group, items: rows }) => (
                <div key={group} className={styles.content3}>
                  <div className={styles.text2}>{group}</div>
                  {rows.map((item) => (
                    <AddMenuRow
                      key={item.id}
                      item={item}
                      searching={query.trim().length > 0}
                      onActivate={activate}
                    />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </PopoverSurface>
    </Popover>
  );
}

function AddMenuRow({
  item,
  searching,
  onActivate,
}: {
  item: PipelineAddItem;
  searching: boolean;
  onActivate: (item: PipelineAddItem) => void;
}) {
  const styles = useStyles();

  const isCheck = item.kind === "wrap";
  return (
    <Button
      role="menuitem"
      aria-disabled={item.disabled || undefined}
      disabled={item.disabled}
      title={
        item.disabled
          ? `${item.label} is not applicable to the current frame`
          : undefined
      }
      onClick={() => onActivate(item)}
      className={mergeClasses(
        styles.button,
        styles.button2,
        item.disabled ? styles.button3 : styles.button4,
      )}
      appearance="subtle"
      size="small"
    >
      <span className={styles.content4} aria-hidden>
        {isCheck && item.checked ? "✓" : ""}
      </span>
      <span className={styles.truncated}>{item.label}</span>
      <span className={styles.text3}>{searching ? item.group : ""}</span>
    </Button>
  );
}
