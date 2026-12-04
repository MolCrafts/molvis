import {
  Combobox,
  makeStyles,
  Option,
  OptionGroup,
  tokens,
} from "@fluentui/react-components";
import { type AnalysisDefinition, stripCode } from "@molcrafts/molvis-stage";
import type React from "react";
import { useMemo, useState } from "react";
import { InlineCode } from "./InlineCode";

const useStyles = makeStyles({
  field: { flex: 1, minWidth: 0 },
  reason: {
    display: "block",
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
  },
});
export interface PickerEntry {
  analysis: AnalysisDefinition;
  /** Unmet-requirement reason, shown under a disabled item. */
  blockedReason?: string;
}

export interface PickerGroup {
  category: { id: string; label: string };
  entries: PickerEntry[];
}

interface AnalysisPickerProps {
  groups: PickerGroup[];
  selected: AnalysisDefinition | undefined;
  onSelect: (analysisId: string) => void;
  /**
   * Render each blocked item's reason inline. Suppressed when no frame is
   * loaded, where every reason is the same and repeating it is noise.
   */
  showBlockedReasons?: boolean;
  /** When false, the catalog cannot be opened (no structure loaded). */
  enabled?: boolean;
  /** True while requirements are being re-probed against loaded data. */
  probing?: boolean;
}

/**
 * Searchable flat catalog of analyses, grouped by molrs compute category.
 * Replaces nested dropdown submenus which are awkward in a narrow sidebar.
 */
export const AnalysisPicker: React.FC<AnalysisPickerProps> = ({
  groups,
  selected,
  onSelect,
  showBlockedReasons = true,
  enabled = true,
  probing = false,
}) => {
  const styles = useStyles();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map(({ category, entries }) => ({
        category,
        entries: entries.filter(({ analysis }) => {
          const hay =
            `${analysis.label} ${analysis.id} ${category.label}`.toLowerCase();
          return hay.includes(q);
        }),
      }))
      .filter((g) => g.entries.length > 0);
  }, [groups, query]);

  const runnable = groups.reduce(
    (n, group) =>
      n + group.entries.filter((entry) => !entry.blockedReason).length,
    0,
  );
  const total = groups.reduce((n, group) => n + group.entries.length, 0);
  return (
    <Combobox
      appearance="underline"
      className={styles.field}
      aria-label="Analysis"
      aria-busy={probing}
      disabled={!enabled}
      open={open && enabled}
      value={open ? query : (selected?.label ?? "")}
      placeholder={selected?.label ?? "Choose analysis"}
      selectedOptions={selected ? [selected.id] : []}
      onOpenChange={(_, data) => {
        setOpen(data.open);
        if (!data.open) setQuery("");
      }}
      onChange={(event) => {
        setQuery(event.target.value);
        setOpen(true);
      }}
      onOptionSelect={(_, data) => {
        if (filtered.length && data.optionValue) onSelect(data.optionValue);
      }}
      listbox={{ "aria-label": `Analyses, ${runnable} of ${total} available` }}
    >
      {filtered.length === 0 && (
        <OptionGroup label={`No analyses match “${query.trim()}”.`}>
          <Option>Clear filter</Option>
        </OptionGroup>
      )}
      {filtered.map(({ category, entries }) => (
        <OptionGroup key={category.id} label={category.label}>
          {entries.map(({ analysis, blockedReason }) => (
            <Option
              key={analysis.id}
              value={analysis.id}
              text={analysis.label}
              disabled={blockedReason !== undefined}
              title={blockedReason ? stripCode(blockedReason) : undefined}
            >
              <span>
                {analysis.label}
                {blockedReason && showBlockedReasons && (
                  <span className={styles.reason}>
                    <InlineCode text={blockedReason} />
                  </span>
                )}
              </span>
            </Option>
          ))}
        </OptionGroup>
      ))}
    </Combobox>
  );
};
