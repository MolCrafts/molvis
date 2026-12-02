import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  makeStyles,
  mergeClasses,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import { SpinnerIosRegular, WandRegular } from "@fluentui/react-icons";

import { EditMode, type Molvis } from "@molcrafts/molvis-stage";

import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";

import { useReportOperationStatus } from "@/hooks/useReportOperationStatus";
import { useViewerOperation } from "@/hooks/useViewerOperation";

import { usePluginModePanels } from "@/plugins";

import { DownloadStructureSection } from "./DownloadStructureSection";
import { MolvisSketch, type MolvisSketchRef } from "./MolvisSketch";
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
  accordion: {
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
  accordion2: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
  },
  accordionPanel: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
    "& > :not(:last-child)": { marginBottom: 0 },
  },
  loader2: {
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

interface EditPanelProps {
  app: Molvis | null;
}

type EditSection = string;

const GENERATE_COPY = {
  running: "Generating a 3D structure…",
  success: "3D structure ready",
  successDetail: "Click the 3D canvas to place copies (Esc to cancel).",
  error: "Could not generate the 3D structure",
};

/**
 * Edit mode inspector: exclusive accordion of native and plugin sections.
 * Only one section is open at a time. Sections use flat divider chrome
 * (InspectorSection default border-b) — no nested cards.
 */
export const EditPanel: React.FC<EditPanelProps> = ({ app }) => {
  const styles = useStyles();

  const sketchRef = useRef<MolvisSketchRef>(null);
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

  const handleDrawing = useCallback(() => {
    if (!app) return;
    void runGeneration(() => {
      const mode = app.mode;
      if (!(mode instanceof EditMode)) {
        throw new Error("Switch to Edit mode first");
      }
      const frame2d = sketchRef.current?.toFrame();
      if (!frame2d) {
        throw new Error("Draw a molecule first");
      }
      mode.placeConformer(frame2d);
    }, GENERATE_COPY);
  }, [app, runGeneration]);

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
  const sketchOpen = openSection === "sketch";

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

        <Accordion
          className={mergeClasses(
            styles.accordion,
            sketchOpen && styles.accordion2,
          )}
          collapsible
          openItems={openSection === "sketch" ? ["sketch"] : []}
          onToggle={(_, data) =>
            setOpenSection(data.openItems.length ? "sketch" : null)
          }
        >
          <AccordionItem
            value="sketch"
            className={sketchOpen ? styles.accordion2 : undefined}
          >
            <AccordionHeader size="small">Sketch</AccordionHeader>
            <AccordionPanel
              hidden={openSection !== "sketch"}
              collapseMotion={null}
              className={sketchOpen ? styles.accordionPanel : undefined}
            >
              <MolvisSketch
                ref={sketchRef}
                disabled={busy}
                minHeight={sketchOpen ? 260 : 0}
                extraActions={
                  <Button
                    aria-label="Generate 3D from sketch & place"
                    icon={
                      busy ? (
                        <SpinnerIosRegular className={styles.loader2} />
                      ) : (
                        <WandRegular />
                      )
                    }
                    disabled={busy}
                    onClick={handleDrawing}
                    onPointerDown={(e) => e.stopPropagation()}
                    appearance="subtle"
                    size="small"
                  />
                }
              />
            </AccordionPanel>
          </AccordionItem>
        </Accordion>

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
