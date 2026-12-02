import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  makeStyles,
  NavDrawer,
  NavItem,
  Subtitle2,
  Text,
  ToolbarButton,
  Tooltip,
  tokens,
  useId,
} from "@fluentui/react-components";
import { DismissRegular, SettingsRegular } from "@fluentui/react-icons";

import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useMemo, useState } from "react";
import {
  PluginsSection,
  usePluginRuntimeStates,
  usePluginSettingsSections,
} from "@/plugins";
import { AppearanceSection } from "./AppearanceSection";
import { AppSection } from "./AppSection";
import { CameraSection } from "./CameraSection";
import { GraphicsSection } from "./GraphicsSection";
import { GridSection } from "./GridSection";
import { LightingEffectsSection } from "./LightingEffectsSection";
import { MaterialSection } from "./MaterialSection";
import { StageStyleSection } from "./StageStyleSection";

interface SettingsDialogProps {
  app: Molvis | null;
}

interface SettingsEntry {
  id: string;
  label: string;
  content: React.ReactNode;
}
const useStyles = makeStyles({
  surface: {
    width: "min(47.5rem,95%)",
    maxWidth: "95%",
    maxHeight: "calc(100% - 2rem)",
    display: "flex",
    flexDirection: "column",
  },
  body: { minHeight: 0, flex: 1, gridTemplateRows: "auto minmax(0,1fr)" },
  content: { margin: 0, padding: 0 },
  layout: {
    display: "grid",
    gridTemplateColumns: "12rem minmax(0, 1fr)",
    minHeight: "min(28rem, 65vh)",
    "@media (max-width: 520px)": { gridTemplateColumns: "minmax(0, 1fr)" },
  },
  tabs: {
    width: "100%",
    minWidth: 0,
    alignItems: "stretch",
    backgroundColor: tokens.colorNeutralBackground4,
    padding: tokens.spacingVerticalS,
    "& button": { justifyContent: "flex-start", whiteSpace: "nowrap" },
    "@media (max-width: 520px)": { flexDirection: "row", flexWrap: "wrap" },
  },
  panel: {
    padding: tokens.spacingHorizontalXXL,
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    minWidth: 0,
    "& section, & fieldset": {
      display: "grid",
      gap: tokens.spacingVerticalM,
      alignContent: "start",
      minWidth: 0,
    },
  },
});

export const SettingsDialog: React.FC<SettingsDialogProps> = ({ app }) => {
  const styles = useStyles();
  const id = useId("settings");
  const [selected, setSelected] = useState("appearance");
  const pluginSections = usePluginSettingsSections();
  const pluginStates = usePluginRuntimeStates();
  const sections = useMemo<SettingsEntry[]>(() => {
    const builtIns: SettingsEntry[] = [
      {
        id: "appearance",
        label: "Appearance",
        content: <AppearanceSection app={app} sectionId="appearance" />,
      },
      {
        id: "plugins",
        label: "Plugins",
        content: <PluginsSection sectionId="plugins" />,
      },
      {
        id: "app",
        label: "App",
        content: <AppSection sectionId="app" />,
      },
      {
        id: "style",
        label: "Style",
        content: <StageStyleSection app={app} sectionId="style" />,
      },
      {
        id: "material",
        label: "Material",
        content: <MaterialSection app={app} sectionId="material" />,
      },
      {
        id: "lighting-effects",
        label: "Lighting and effects",
        content: (
          <LightingEffectsSection app={app} sectionId="lighting-effects" />
        ),
      },
      {
        id: "graphics",
        label: "Graphics",
        content: <GraphicsSection app={app} sectionId="graphics" />,
      },
      {
        id: "grid",
        label: "Grid",
        content: <GridSection app={app} sectionId="grid" />,
      },
      {
        id: "camera",
        label: "Camera",
        content: <CameraSection app={app} sectionId="camera" />,
      },
    ];
    const contributed = pluginSections.map((section) => {
      const PluginSettings = section.render;
      const owner = pluginStates.find(
        (state) => state.id && section.id.startsWith(`plugin.${state.id}.`),
      );
      const groupLabel = section.group ?? owner?.name ?? "Plugin";
      return {
        id: section.id,
        label: `${groupLabel} · ${section.title}`,

        groupLabel,
        order: section.order,

        content: (
          <section>
            <PluginSettings app={app} />
            {owner?.version ? <Text size={200}>v{owner.version}</Text> : null}
          </section>
        ),
      };
    });
    contributed.sort(
      (a, b) =>
        (a.groupLabel ?? "").localeCompare(b.groupLabel ?? "") ||
        (a.order ?? 0) - (b.order ?? 0),
    );
    return builtIns.concat(contributed);
  }, [app, pluginSections, pluginStates]);

  const active = sections.find((item) => item.id === selected) ?? sections[0];
  return (
    <Dialog>
      <Tooltip content="Settings" relationship="label">
        <DialogTrigger disableButtonEnhancement>
          <ToolbarButton aria-label="Settings" icon={<SettingsRegular />} />
        </DialogTrigger>
      </Tooltip>
      <DialogSurface className={styles.surface}>
        <DialogBody className={styles.body}>
          <DialogTitle
            action={
              <DialogTrigger action="close" disableButtonEnhancement>
                <Tooltip content="Close" relationship="label">
                  <Button
                    aria-label="Close"
                    appearance="subtle"
                    icon={<DismissRegular />}
                  />
                </Tooltip>
              </DialogTrigger>
            }
          >
            Settings
          </DialogTitle>
          <DialogContent className={styles.content}>
            <div className={styles.layout}>
              <NavDrawer
                type="inline"
                open
                density="small"
                className={styles.tabs}
                aria-label="Settings sections"
                selectedValue={active.id}
                onNavItemSelect={(_, data) => setSelected(String(data.value))}
              >
                {sections.map((entry) => (
                  <NavItem
                    as="button"
                    key={entry.id}
                    value={entry.id}
                    id={id + entry.id}
                    aria-controls={
                      active.id === entry.id ? `${id}-panel` : undefined
                    }
                  >
                    {entry.label}
                  </NavItem>
                ))}
              </NavDrawer>
              <section
                id={`${id}-panel`}
                className={styles.panel}
                aria-labelledby={id + active.id}
              >
                <Subtitle2 as="h2">{active.label}</Subtitle2>
                {active.content}
              </section>
            </div>
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
