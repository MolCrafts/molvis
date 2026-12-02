import { Field, Select } from "@fluentui/react-components";
/**
 * Dropdown of available `cluster_N` columns for COM / Rg modifiers.
 */

import { listClusterColumns, type Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useMemo } from "react";

const AUTO = "__auto__";

interface Props {
  app: Molvis | null;
  value: string;
  onChange: (column: string) => void;
  /** Extra columns to offer even if not on the current frame (e.g. upstream Cluster). */
  extraColumns?: string[];
}

export const ClusterMaskSelect: React.FC<Props> = ({
  app,
  value,
  onChange,
  extraColumns = [],
}) => {
  const options = useMemo(() => {
    const fromFrame = app?.system.frame
      ? listClusterColumns(app.system.frame)
      : [];
    const set = new Set<string>([...fromFrame, ...extraColumns]);
    return [...set].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    );
  }, [app, extraColumns, app?.system.frame]);

  return (
    <Field label="Cluster mask">
      <Select
        appearance="underline"
        value={value || AUTO}
        onChange={(_, data) => onChange(data.value === AUTO ? "" : data.value)}
      >
        <option value={AUTO}>Auto (latest cluster_N)</option>
        {options.map((column) => (
          <option key={column} value={column}>
            {column}
          </option>
        ))}
      </Select>
    </Field>
  );
};
