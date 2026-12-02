import { Button, makeStyles, tokens } from "@fluentui/react-components";
import { ArrowUploadRegular, FolderOpenRegular } from "@fluentui/react-icons";

const useStyles = makeStyles({
  canvas: {
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.spacingVerticalM,
    pointerEvents: "none",
    color: tokens.colorNeutralForegroundStaticInverted,
  },
  open: { pointerEvents: "auto" },
});

export function EmptyCanvas({ onOpen }: { onOpen: () => void }) {
  const styles = useStyles();
  return (
    <div className={styles.canvas}>
      <ArrowUploadRegular fontSize={32} aria-hidden />
      <p>Drop a structure file here</p>
      <Button
        className={styles.open}
        appearance="primary"
        icon={<FolderOpenRegular />}
        onClick={onOpen}
      >
        Open
      </Button>
    </div>
  );
}
