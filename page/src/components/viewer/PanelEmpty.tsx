import { Button, makeStyles, tokens } from "@fluentui/react-components";
import type { ReactNode } from "react";

const useStyles = makeStyles({
  line: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalS,
    color: tokens.colorNeutralForeground2,
  },
});

export function PanelEmpty({
  children,
  onClear,
}: {
  children: ReactNode;
  onClear?: () => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.line}>
      <p>{children}</p>
      {onClear && (
        <Button size="small" onClick={onClear}>
          Clear filter
        </Button>
      )}
    </div>
  );
}
