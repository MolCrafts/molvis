import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Label,
  makeStyles,
  Select,
  ToggleButton,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

import type {
  BondColumnMapping,
  BondMappingDecision,
  PickBondMapping,
} from "@molcrafts/molvis-stage/io";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";

const useStyles = makeStyles({
  dialogSurface: {
    maxWidth: "28rem",
    gap: tokens.spacingHorizontalM,
    padding: tokens.spacingHorizontalL,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  grid: {
    gridTemplateColumns: "7.5rem minmax(0, 1fr)",
    display: "grid",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  select: {
    height: "24px",
    width: "100%",
    minWidth: "0px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  fieldset: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  legend: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1.4",
    color: tokens.colorNeutralForeground2,
  },
  text2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorStatusDangerForeground1,
  },
});

interface PickerState {
  filename: string;
  candidates: string[];
}

const BondMappingPickerContext = createContext<PickBondMapping | null>(null);

/**
 * Provides the OVITO-style "map columns to atomi/atomj" dialog as a
 * single shared modal, mirroring the {@link FormatPickerProvider}
 * pattern. The active load flow calls {@link useBondMappingPicker}'s
 * resolver when a parsed `bonds` block lacks the canonical index
 * columns; the dialog's resolution becomes the load's
 * {@link BondColumnMapping} (or `null` to cancel the load).
 */
export const BondMappingPickerProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [state, setState] = useState<PickerState | null>(null);
  const resolverRef = useRef<((m: BondMappingDecision) => void) | null>(null);

  const close = useCallback((decision: BondMappingDecision) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setState(null);
    resolve?.(decision);
  }, []);

  const pickBondMapping = useCallback<PickBondMapping>(
    (filename, candidates) => {
      return new Promise<BondMappingDecision>((resolve) => {
        resolverRef.current?.(null);
        resolverRef.current = resolve;
        setState({ filename, candidates });
      });
    },
    [],
  );

  return (
    <BondMappingPickerContext.Provider value={pickBondMapping}>
      {children}
      {state && (
        <BondColumnMappingDialog
          filename={state.filename}
          candidates={state.candidates}
          onConfirm={(m) => close(m)}
          onCancel={() => close(null)}
        />
      )}
    </BondMappingPickerContext.Provider>
  );
};

export function useBondMappingPicker(): PickBondMapping {
  const value = useContext(BondMappingPickerContext);
  if (!value) {
    throw new Error(
      "useBondMappingPicker must be used within <BondMappingPickerProvider>",
    );
  }
  return value;
}

interface BondColumnMappingDialogProps {
  filename: string;
  candidates: string[];
  onConfirm: (mapping: BondColumnMapping) => void;
  onCancel: () => void;
}

const BondColumnMappingDialog: React.FC<BondColumnMappingDialogProps> = ({
  filename,
  candidates,
  onConfirm,
  onCancel,
}) => {
  const styles = useStyles();

  // Default to the first two candidate columns. For LAMMPS dump local
  // bonds (`c_X[1] c_X[2] c_X[3]` etc.) the bond ID is usually first
  // and the two atom indices are next, so guessing the second and third
  // would often be more correct — but `c_X[2]` and `c_X[3]` aren't a
  // universal convention. First-two is the safest starting guess and
  // the user can override before confirming.
  const initialI = candidates[0] ?? "";
  const initialJ = candidates[1] ?? candidates[0] ?? "";

  const [atomiSource, setAtomiSource] = useState(initialI);
  const [atomjSource, setAtomjSource] = useState(initialJ);
  // Default offset = -1: LAMMPS dump-local writes 1-indexed atom IDs.
  // Users loading already-0-indexed data flip the radio.
  const [offset, setOffset] = useState<number>(-1);

  const conflict = atomiSource && atomjSource && atomiSource === atomjSource;
  const canConfirm = atomiSource && atomjSource && !conflict;

  const handleConfirm = useCallback(() => {
    if (!canConfirm) return;
    onConfirm({ atomiSource, atomjSource, offset });
  }, [atomiSource, atomjSource, offset, canConfirm, onConfirm]);

  return (
    <Dialog open onOpenChange={(_, { open }) => !open && onCancel()}>
      <DialogSurface className={styles.dialogSurface}>
        <DialogBody>
          <DialogTitle
            action={
              <Tooltip content="Close dialog" relationship="label">
                <DialogTrigger action="close" disableButtonEnhancement>
                  <Button appearance="subtle" icon={<DismissRegular />} />
                </DialogTrigger>
              </Tooltip>
            }
          >
            Map bond columns
          </DialogTitle>
          <DialogContent>
            <p>
              Bonds block lacks canonical <code>atomi</code>/<code>atomj</code>—
              map which columns are the two endpoint atom IDs.
            </p>
            <div className={styles.content}>
              <div className={styles.truncated} title={filename}>
                {filename}
              </div>

              <div className={styles.grid}>
                <Label htmlFor="atomi-select" className={styles.label}>
                  First atom
                </Label>
                <Select
                  appearance="underline"
                  value={atomiSource}
                  onChange={(_, { value }) => setAtomiSource(value)}
                  id="atomi-select"
                  className={styles.select}
                >
                  {candidates.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </Select>

                <Label htmlFor="atomj-select" className={styles.label}>
                  Second atom
                </Label>
                <Select
                  appearance="underline"
                  value={atomjSource}
                  onChange={(_, { value }) => setAtomjSource(value)}
                  id="atomj-select"
                  className={styles.select}
                >
                  {candidates.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </Select>

                <Label className={styles.label}>Index base</Label>
                <fieldset className={styles.fieldset}>
                  <legend className={styles.legend}>Index base</legend>
                  <ToggleButton
                    checked={offset === -1}
                    onClick={() => setOffset(-1)}
                    appearance="subtle"
                    size="small"
                  >
                    1-indexed
                  </ToggleButton>
                  <ToggleButton
                    checked={offset === 0}
                    onClick={() => setOffset(0)}
                    appearance="subtle"
                    size="small"
                  >
                    0-indexed
                  </ToggleButton>
                </fieldset>
              </div>

              <p className={styles.text}>
                Values resolve against <code>atoms.id</code> when present. Index
                base applies only as a fallback for positional indices.
              </p>

              {conflict && (
                <div className={styles.text2}>
                  First and second atom columns must differ.
                </div>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onCancel} appearance="secondary" size="small">
              Cancel
            </Button>
            <Button
              disabled={!canConfirm}
              onClick={handleConfirm}
              appearance="primary"
              size="small"
            >
              Apply mapping
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
