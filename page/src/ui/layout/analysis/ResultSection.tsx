import {
  Button,
  Caption1Strong,
  MessageBar,
  MessageBarBody,
  makeStyles,
  shorthands,
  Tab,
  TabList,
  Tooltip,
  tokens,
  useId,
} from "@fluentui/react-components";
import { ArrowDownloadRegular } from "@fluentui/react-icons";
import type React from "react";
import { createContext, useState } from "react";

export const ResultCommands = createContext<HTMLElement | null>(null);

const useStyles = makeStyles({
  messageBar: { marginTop: 0, marginBottom: tokens.spacingVerticalS },
  section: {
    paddingInline: tokens.spacingHorizontalS,
    paddingBlockStart: tokens.spacingVerticalS,
  },
  row: {
    marginBottom: tokens.spacingVerticalS,
    display: "flex",

    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
  heading: {
    minHeight: "32px",
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  title: { flex: 1 },
  commands: { display: "flex", alignItems: "center" },
  content2: { marginTop: 0 },
  messageBar2: { marginTop: tokens.spacingVerticalS },
});

interface ResultSectionProps {
  /** When true, show an "outdated" alert — params/scope changed since last run. */
  stale?: boolean;
  /** Optional CSV/export handler shown in the header row. */
  onExport?: () => void;
  exportLabel?: string;
  /** Failures / skipped frames note. */
  failures?: number;
  /** Chart pane (required when using tabs). */
  chart?: React.ReactNode;
  /** Data/table pane; when omitted, only chart (or children) is shown. */
  data?: React.ReactNode;
  /** Fallback single body when not using chart/data tabs. */
  children?: React.ReactNode;
}

/**
 * Shared Result block: Chart | Data line tabs, export, stale + failures.
 */
export const ResultSection: React.FC<ResultSectionProps> = ({
  stale = false,
  onExport,
  exportLabel = "Export CSV",
  failures = 0,
  chart,
  data,
  children,
}) => {
  const styles = useStyles();
  const id = useId();

  const [commands, setCommands] = useState<HTMLDivElement | null>(null);
  const [tab, setTab] = useState("chart");
  const useTabs = chart !== undefined && data !== undefined;

  return (
    <section className={styles.section}>
      <div className={styles.heading}>
        <Caption1Strong as="h3" className={styles.title}>
          Result
        </Caption1Strong>
        {onExport && (
          <Tooltip content={exportLabel} relationship="label">
            <Button
              icon={<ArrowDownloadRegular />}
              onClick={onExport}
              appearance="subtle"
              size="small"
            />
          </Tooltip>
        )}
        <div className={styles.commands} ref={setCommands} />
      </div>

      <ResultCommands.Provider value={commands}>
        {stale && (
          <MessageBar intent="warning" className={styles.messageBar}>
            <MessageBarBody>
              Parameters or scope changed — re-run to refresh this result.
            </MessageBarBody>
          </MessageBar>
        )}
        {useTabs ? (
          <div>
            <div className={styles.row}>
              <TabList
                aria-label="Result view"
                selectedValue={tab}
                onTabSelect={(_, { value }) => setTab(String(value))}
              >
                <Tab
                  id={`${id}chart`}
                  aria-controls={`${id}chart-panel`}
                  value="chart"
                >
                  Chart
                </Tab>
                <Tab
                  id={`${id}data`}
                  aria-controls={`${id}data-panel`}
                  value="data"
                >
                  Data
                </Tab>
              </TabList>
            </div>
            <div
              id={`${id}chart-panel`}
              aria-labelledby={`${id}chart`}
              role="tabpanel"
              className={styles.content2}
              hidden={tab !== "chart"}
            >
              {chart}
            </div>
            <div
              id={`${id}data-panel`}
              aria-labelledby={`${id}data`}
              role="tabpanel"
              className={styles.content2}
              hidden={tab !== "data"}
            >
              {data}
            </div>
          </div>
        ) : (
          (chart ?? children)
        )}
        {failures > 0 && (
          <MessageBar intent="info" className={styles.messageBar2}>
            <MessageBarBody>
              {failures} frame{failures === 1 ? "" : "s"} skipped
            </MessageBarBody>
          </MessageBar>
        )}
      </ResultCommands.Provider>
    </section>
  );
};
