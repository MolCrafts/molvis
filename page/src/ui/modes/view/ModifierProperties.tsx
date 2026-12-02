import { Link, makeStyles, Tooltip, tokens } from "@fluentui/react-components";
import { QuestionCircleRegular } from "@fluentui/react-icons";
import {
  DataSource,
  type Modifier,
  ModifierCapability,
  type Molvis,
  type PipelineEntry,
  Session,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { molpyDocsForModifier } from "@/lib/molpy-docs";
import { modifierUsesLeftConfig, resolveModifierPanel } from "@/plugins";
import { ParentSelector } from "./pipeline/ParentSelector";

const useStyles = makeStyles({
  text: {
    paddingInline: tokens.spacingHorizontalXS,
    textAlign: "center",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  surface: {
    paddingInline: tokens.spacingHorizontalL,
  },
  row: {
    marginBottom: tokens.spacingVerticalS,
    display: "flex",
    minWidth: "0px",
    height: "36px",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  h4: {
    minWidth: "0px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightSemibold,
    letterSpacing: "0.03em",
    color: tokens.colorNeutralForeground2,
  },
});

interface ModifierPropertiesProps {
  modifier: PipelineEntry;
  allEntries: readonly PipelineEntry[];
  app: Molvis | null;
  onUpdate: () => void;
}

export const ModifierProperties: React.FC<ModifierPropertiesProps> = ({
  modifier,
  allEntries,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  // Any selection consumer (incl. Invert/Expand which also produce) can
  // pick which upstream producer scopes its input.
  const showParentSelector =
    !(modifier instanceof DataSource) &&
    !(modifier instanceof Session) &&
    (modifier as Modifier).capabilities.has(
      ModifierCapability.ConsumesSelection,
    );

  // Analysis-nature / mesh modifiers: left = compute, right = draw params.
  const usesLeft = modifierUsesLeftConfig(modifier);
  const Panel = resolveModifierPanel(modifier);
  const content: React.ReactNode = Panel ? (
    <Panel
      modifier={modifier}
      app={app}
      onUpdate={onUpdate}
      surface={usesLeft ? "draw" : "full"}
    />
  ) : usesLeft ? (
    <p className={styles.text}>Draw params here · compute on the left</p>
  ) : (
    <p className={styles.text}>No properties</p>
  );

  // First line is always the registry / type name ("Source", "Slice", …)
  // — never a filename or display alias.
  const title = modifier.name;
  const docsHref =
    modifier instanceof DataSource ? null : molpyDocsForModifier(modifier.name);

  return (
    <div className={styles.surface}>
      <div className={styles.row}>
        <h4 className={styles.h4}>{title}</h4>
        {docsHref ? (
          <Tooltip content="Handbook" relationship="label">
            <Link
              aria-label="Handbook"
              target="_blank"
              rel="noreferrer"
              href={docsHref}
            >
              <QuestionCircleRegular aria-hidden />
            </Link>
          </Tooltip>
        ) : null}
      </div>
      {showParentSelector && (
        <ParentSelector
          // `showParentSelector` already excluded sources — only a modifier
          // reaches here.
          modifier={modifier as Modifier}
          allEntries={allEntries}
          app={app}
          onUpdate={onUpdate}
        />
      )}
      {content}
    </div>
  );
};
