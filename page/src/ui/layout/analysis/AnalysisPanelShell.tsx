import { makeStyles, mergeClasses } from "@fluentui/react-components";

import type React from "react";

const useStyles = makeStyles({
  column: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
  },
  scrollArea: { minHeight: "0px", flex: "1", overflowY: "auto" },
  content: { flexShrink: "0" },
});

interface AnalysisPanelShellProps {
  /** Scrollable body: scope, parameters, results. */
  children: React.ReactNode;
  /** Fixed footer, typically {@link AnalysisRunBar}. */
  footer?: React.ReactNode;
  className?: string;
}

/**
 * Fills the analysis column: body scrolls; footer is pinned to the true bottom
 * of the side panel (not mid-content sticky).
 */
export const AnalysisPanelShell: React.FC<AnalysisPanelShellProps> = ({
  children,
  footer,
  className,
}) => {
  const styles = useStyles();
  return (
    <div className={mergeClasses(styles.column, className)}>
      <div className={styles.scrollArea}>{children}</div>
      {footer && <div className={styles.content}>{footer}</div>}
    </div>
  );
};
