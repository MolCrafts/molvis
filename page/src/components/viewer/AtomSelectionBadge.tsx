import { Badge } from "@fluentui/react-components";
import { CursorRegular } from "@fluentui/react-icons";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useSelectedAtoms } from "@/hooks/useSelectedAtoms";

export interface AtomSelectionBadgeProps {
  app: Molvis | null;
  compact?: boolean;
}

/** Neutral, live selection summary for the viewer toolbar. */
export const AtomSelectionBadge: React.FC<AtomSelectionBadgeProps> = ({
  app,
  compact = false,
}) => {
  const selectedAtoms = useSelectedAtoms(app);
  const count = selectedAtoms.length;

  if (count === 0) return null;

  return (
    <Badge
      appearance="tint"
      color="informative"
      icon={<CursorRegular />}
      role="status"
      aria-live="polite"
      aria-label={`${count} ${count === 1 ? "atom" : "atoms"} selected`}
    >
      {count}
      {compact ? "" : " selected"}
    </Badge>
  );
};
