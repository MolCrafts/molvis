import {
  Button,
  Caption1Strong,
  makeStyles,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { DeleteRegular } from "@fluentui/react-icons";
import { MeasureMode, type Molvis } from "@molcrafts/molvis-stage";
import { useEffect, useReducer } from "react";

const useStyles = makeStyles({
  header: {
    height: "36px",
    paddingInline: tokens.spacingHorizontalS,
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  title: { flex: 1, paddingLeft: tokens.spacingHorizontalS },
  number: {
    textAlign: "right",
    fontVariantNumeric: "tabular-nums",
  },
  empty: {
    paddingInline: tokens.spacingHorizontalL,
    color: tokens.colorNeutralForeground2,
  },
});

export function MeasurePanel({ app }: { app: Molvis | null }) {
  const styles = useStyles();
  const [, refresh] = useReducer((value) => value + 1, 0);
  useEffect(() => app?.events.on("measurements-change", refresh), [app]);
  const mode = app?.mode;
  if (!(mode instanceof MeasureMode)) return null;
  const rows = mode.readings;
  return (
    <section aria-label="Measurements">
      <header className={styles.header}>
        <Caption1Strong className={styles.title}>Measurements</Caption1Strong>
        <Select
          appearance="underline"
          size="small"
          aria-label="Distance unit"
          value={mode.distanceUnit}
          onChange={(_, data) => {
            mode.distanceUnit = data.value;
            mode.updateAllLabels();
          }}
        >
          <option value="angstrom">Å</option>
          <option value="nanometer">nm</option>
          <option value="picometer">pm</option>
        </Select>
        <Select
          appearance="underline"
          size="small"
          aria-label="Angle unit"
          value={mode.angleUnit}
          onChange={(_, data) => {
            mode.angleUnit = data.value;
            mode.updateAllLabels();
          }}
        >
          <option value="degrees">°</option>
          <option value="radians">rad</option>
        </Select>
        <Tooltip content="Clear measurements" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            icon={<DeleteRegular />}
            disabled={!rows.length}
            onClick={() => mode.clearAllMeasurements()}
          />
        </Tooltip>
      </header>
      {rows.length ? (
        <Table size="small" aria-label="Measurements">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Type</TableHeaderCell>
              <TableHeaderCell>Atoms</TableHeaderCell>
              <TableHeaderCell
                button={{ style: { justifyContent: "flex-end" } }}
              >
                Value
              </TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  {row.type[0].toUpperCase() + row.type.slice(1)}
                </TableCell>
                <TableCell>{row.atoms.join(", ")}</TableCell>
                <TableCell className={styles.number}>{row.value}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className={styles.empty}>Select atoms in order to measure.</p>
      )}
    </section>
  );
}
