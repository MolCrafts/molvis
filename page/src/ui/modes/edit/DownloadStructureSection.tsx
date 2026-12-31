import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  Input,
  makeStyles,
  Select,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownloadRegular, SpinnerIosRegular } from "@fluentui/react-icons";
import type { Frame } from "@molcrafts/molvis-stage";

import type React from "react";
import { useEffect, useState } from "react";

import { useReportOperationStatus } from "@/hooks/useReportOperationStatus";
import { useViewerOperation } from "@/hooks/useViewerOperation";
import { downloadStructure, SOURCES } from "./download-structure";

const useStyles = makeStyles({
  select: {
    height: "24px",
    width: "100%",
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  text: {
    marginLeft: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground2,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  input: {
    height: "24px",
    flex: "1",
    minWidth: "0px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontFamily: tokens.fontFamilyMonospace,
  },
  button: { flexShrink: "0" },
  loader2: {
    height: "14px",
    width: "14px",
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  download: { height: "14px", width: "14px" },
});

interface DownloadStructureSectionProps {
  /** Called with a 3D {@link Frame} when the source already provides
   * coordinates (e.g. PubChem 3D SDF). The parent places it as-is
   * without running any 3D generator. Takes ownership of the frame. */
  onFrameFetched: (frame: Frame) => void;
  /** Disable controls while the parent is placing. */
  disabled?: boolean;
  /** Let the builder lock sibling tools while the request is active. */
  onBusyChange?: (busy: boolean) => void;
  /** Controlled accordion open state (Edit panel exclusive sections). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

const DOWNLOAD_COPY = {
  running: "Fetching the structure…",
  success: "3D structure ready",
  successDetail: "Click the 3D canvas to place copies (Esc to cancel).",
  error: "Could not download the structure",
};

export const DownloadStructureSection: React.FC<
  DownloadStructureSectionProps
> = ({
  onFrameFetched,
  onBusyChange,
  disabled = false,
  open,
  onOpenChange,
  className,
}) => {
  const styles = useStyles();

  const [source, setSource] = useState("pubchem");
  const [query, setQuery] = useState<string>("");
  const {
    feedback,
    running: fetching,
    run: runDownload,
    reset: resetDownload,
  } = useViewerOperation();
  useReportOperationStatus(feedback);

  const current = SOURCES.find((s) => s.value === source) ?? SOURCES[0];
  const busy = disabled || fetching;

  useEffect(() => {
    onBusyChange?.(fetching);
    return () => onBusyChange?.(false);
  }, [fetching, onBusyChange]);

  useEffect(() => {
    if (disabled) resetDownload();
  }, [disabled, resetDownload]);

  const handleDownload = async () => {
    await runDownload(
      () => downloadStructure(current, query, onFrameFetched),
      DOWNLOAD_COPY,
      { successDurationMs: 2400 },
    );
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !busy) handleDownload();
  };

  return (
    <Accordion
      className={className}
      collapsible
      openItems={open ? ["section"] : []}
      onToggle={(_, data) => onOpenChange?.(data.openItems.length > 0)}
    >
      <AccordionItem value="section">
        <AccordionHeader size="small">Download</AccordionHeader>
        <AccordionPanel hidden={!open} collapseMotion={null}>
          <Select
            appearance="underline"
            value={source}
            disabled={busy}
            onChange={(_, { value: v }) => {
              setSource(v);
              resetDownload();
            }}
            className={styles.select}
            aria-label="Structure source"
            title="Structure source"
          >
            {SOURCES.map((s) => (
              <option key={s.value} value={s.value} disabled={!s.fetchFrame}>
                {s.label}{" "}
                {!s.fetchFrame && <span className={styles.text}>(soon)</span>}
              </option>
            ))}
          </Select>
          <div className={styles.row}>
            <Input
              appearance="underline"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={current.placeholder}
              className={styles.input}
              aria-label={current.idLabel}
              title={current.idLabel}
              disabled={busy}
            />
            <Button
              className={styles.button}
              onClick={handleDownload}
              disabled={busy || !query.trim()}
              title={`Fetch from ${current.label}`}
              aria-label={`Fetch from ${current.label}`}
              appearance="secondary"
              size="small"
            >
              {fetching ? (
                <SpinnerIosRegular className={styles.loader2} />
              ) : (
                <ArrowDownloadRegular className={styles.download} />
              )}
            </Button>
          </div>
        </AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
};
