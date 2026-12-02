import { makeStyles } from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { PipelineTab } from "./PipelineTab";

const useStyles = makeStyles({
  column: {
    display: "flex",
    height: "100%",
    minHeight: "0px",
    minWidth: "0px",
    flex: "1",
    flexDirection: "column",
    overflow: "hidden",
  },
});

interface ViewPanelProps {
  app: Molvis | null;
}

export const ViewPanel: React.FC<ViewPanelProps> = ({ app }) => {
  const styles = useStyles();

  return (
    <div className={styles.column}>
      <PipelineTab app={app} />
    </div>
  );
};
