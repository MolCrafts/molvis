import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

const useStyles = makeStyles({
  bar: {
    minWidth: 0,
    pointerEvents: "auto",
    width: "100%",
    boxSizing: "border-box",
    gridTemplateAreas: '"icon body disclosure actions"',
    gridTemplateColumns: "auto minmax(0, 1fr) auto auto",
    gridTemplateRows: "auto",
    alignItems: "center",
    paddingTop: tokens.spacingVerticalXS,
    paddingBottom: tokens.spacingVerticalXS,
    paddingInline: tokens.spacingHorizontalM,
    whiteSpace: "normal",
    overflowWrap: "anywhere",
  },
  contents: { display: "contents" },
  summary: { gridArea: "body", minWidth: 0 },
  header: { gridArea: "disclosure" },
  dismiss: { paddingInlineEnd: 0 },
  detail: {
    gridColumn: "2 / -1",
    gridRow: 2,
    marginInline: 0,
    marginBlockStart: tokens.spacingVerticalXS,
    minWidth: 0,
  },
  scrollRegion: {
    maxHeight: `calc(8 * ${tokens.lineHeightBase200})`,
    overflowY: "auto",
    userSelect: "text",
  },
  technical: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    whiteSpace: "pre-wrap",
    "&:not(:first-child)": { marginBlockStart: tokens.spacingVerticalXS },
  },
});

export function ErrorBar({
  message,
  explanation,
  detail,
  onDismiss,
}: {
  message: string;
  explanation?: string;
  detail?: string | null;
  onDismiss?: () => void;
}) {
  const styles = useStyles();
  return (
    <MessageBar
      intent="error"
      role="alert"
      layout="multiline"
      bottomReflowSpacer={null}
      className={styles.bar}
    >
      <MessageBarBody className={styles.contents}>
        <Accordion collapsible className={styles.contents}>
          <AccordionItem value="details" className={styles.contents}>
            <span className={styles.summary}>{message}</span>
            <AccordionHeader
              as="div"
              size="small"
              expandIconPosition="end"
              className={styles.header}
            >
              Details
            </AccordionHeader>
            <AccordionPanel
              aria-label="Error details"
              className={styles.detail}
            >
              <div className={styles.scrollRegion}>
                {explanation && <div>{explanation}</div>}
                {detail && <div className={styles.technical}>{detail}</div>}
              </div>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>
      </MessageBarBody>
      {onDismiss && (
        <MessageBarActions
          containerAction={{
            className: styles.dismiss,
            children: (
              <Tooltip content="Dismiss" relationship="label">
                <Button
                  aria-label="Dismiss"
                  appearance="transparent"
                  size="small"
                  icon={<DismissRegular />}
                  onClick={onDismiss}
                />
              </Tooltip>
            ),
          }}
        />
      )}
    </MessageBar>
  );
}
