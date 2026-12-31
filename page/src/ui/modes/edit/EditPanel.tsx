import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  makeStyles,
  Text,
  tokens,
} from "@fluentui/react-components";

import { EditMode, type Molvis } from "@molcrafts/molvis-stage";

import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";

import { useReportOperationStatus } from "@/hooks/useReportOperationStatus";
import { useViewerOperation } from "@/hooks/useViewerOperation";

import { usePluginModePanels } from "@/plugins";

import { DownloadStructureSection } from "./DownloadStructureSection";
import { SmilesInput } from "./SmilesInput";
import { ToolsTab } from "./ToolsTab";

const useStyles = makeStyles({
  row: {
    display: "flex",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingInline: tokens.spacingHorizontalM,
  },
  fieldset: {
    display: "flex",
    height: "100%",
    minHeight: "0px",
    minWidth: "0px",
    flexDirection: "column",
    pointerEvents: "auto",
  },
  column: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
    overflowY: "auto",
  },
});

interface EditPanelProps {
  app: Molvis | null;
}

type EditSection = string;

const GENERATE_COPY = {
  running: "Laying out the molecule…",
  success: "Molecule ready",
  successDetail:
    "Click the 3D canvas to place copies (Esc to cancel). It is flat and has no added hydrogens: add Add Hydrogens and Generate 3D Conformer to the pipeline to make it 3D.",
  error: "Could not read the SMILES string",
};

/**
 * Edit mode inspector: exclusive accordion of native and plugin sections.
 * Only one section is open at a time. Sections use flat divider chrome
 * (InspectorSection default border-b) — no nested cards.
 */
export const EditPanel: React.FC<EditPanelProps> = ({ app }) => {
  const styles = useStyles();

  const pluginPanels = usePluginModePanels("edit");
  const [isEdit, setIsEdit] = useState(false);
  /** Exclusive accordion: at most one open; null = all collapsed. */
  const [openSection, setOpenSection] = useState<EditSection | null>("draw");
  const [downloadBusy, setDownloadBusy] = useState(false);
  const {
    feedback,
    running: generating,
    run: runGeneration,
    reset: resetGeneration,
  } = useViewerOperation();
  useReportOperationStatus(feedback);

  useEffect(() => {
    if (!app) {
      setIsEdit(false);
      return;
    }
    const update = () => setIsEdit(app.mode instanceof EditMode);
    update();
    app.events.on("mode-change", update);
    return () => {
      app.events.off("mode-change", update);
    };
  }, [app]);

  const sectionProps = (id: EditSection) => ({
    open: openSection === id,
    onOpenChange: (next: boolean) => {
      setOpenSection(next ? id : null);
    },
  });

  const handleSmiles = useCallback(
    (smiles: string) => {
      if (!app) return;
      void runGeneration(() => {
        if (!(app.mode instanceof EditMode)) {
          throw new Error("Switch to Edit mode first");
        }
        app.mode.placeSmiles(smiles);
      }, GENERATE_COPY);
    },
    [app, runGeneration],
  );

  const handleDownloadBusyChange = useCallback(
    (next: boolean) => {
      setDownloadBusy(next);
      if (next) resetGeneration();
    },
    [resetGeneration],
  );

  if (!app || !isEdit) {
    return (
      <div className={styles.row}>
        <div>
          <Text weight="semibold">Edit inactive</Text>
        </div>
      </div>
    );
  }

  const busy = generating || downloadBusy;

  return (
    <fieldset
      disabled={busy}
      aria-busy={busy}
      aria-label="Edit tools"
      className={styles.fieldset}
    >
      <div className={styles.column}>
        <Accordion
          collapsible
          openItems={openSection === "draw" ? ["draw"] : []}
          onToggle={(_, data) =>
            setOpenSection(data.openItems.length ? "draw" : null)
          }
        >
          <AccordionItem value={"draw"}>
            <AccordionHeader size="small">Draw</AccordionHeader>
            <AccordionPanel
              hidden={openSection !== "draw"}
              collapseMotion={null}
            >
              <ToolsTab app={app} />
            </AccordionPanel>
          </AccordionItem>
        </Accordion>

        <Accordion
          collapsible
          openItems={openSection === "smiles" ? ["smiles"] : []}
          onToggle={(_, data) =>
            setOpenSection(data.openItems.length ? "smiles" : null)
          }
        >
          <AccordionItem value={"smiles"}>
            <AccordionHeader size="small">SMILES</AccordionHeader>
            <AccordionPanel
              hidden={openSection !== "smiles"}
              collapseMotion={null}
            >
              <SmilesInput onParsed={handleSmiles} disabled={busy} />
            </AccordionPanel>
          </AccordionItem>
        </Accordion>

        <DownloadStructureSection
          {...sectionProps("download")}
          disabled={generating}
          onBusyChange={handleDownloadBusyChange}
          onFrameFetched={(frame) => {
            if (!(app.mode instanceof EditMode)) {
              frame.free();
              throw new Error("Switch to Edit mode first");
            }
            app.mode.pendingMolecule = frame;
          }}
        />

        {pluginPanels.map((panel) => {
          const Panel = panel.render;
          return (
            <Accordion
              key={panel.id}
              collapsible
              openItems={openSection === panel.id ? [panel.id] : []}
              onToggle={(_, data) =>
                setOpenSection(data.openItems.length ? panel.id : null)
              }
            >
              <AccordionItem value={panel.id}>
                <AccordionHeader size="small">
                  {panel.title ?? "Plugin"}
                </AccordionHeader>
                <AccordionPanel
                  hidden={openSection !== panel.id}
                  collapseMotion={null}
                >
                  <ErrorBoundary name={`plugin panel ${panel.id}`}>
                    <Panel app={app} />
                  </ErrorBoundary>
                </AccordionPanel>
              </AccordionItem>
            </Accordion>
          );
        })}
      </div>
    </fieldset>
  );
};
