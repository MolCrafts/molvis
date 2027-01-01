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
import {
  ArrowDownloadRegular,
  CopyRegular,
  DeleteRegular,
} from "@fluentui/react-icons";
import { downloadBlob } from "@molcrafts/molvis-core/save-file";
import {
  type MeasureFormat,
  MeasureMode,
  type Measurements,
  type Molvis,
} from "@molcrafts/molvis-stage";
import { useEffect, useReducer } from "react";
import { copyTextToClipboard } from "@/lib/open-structure";

const distanceUnits: Record<string, string> = {
  angstrom: "Å",
  nanometer: "nm",
  picometer: "pm",
};
const angleUnits: Record<string, string> = { degrees: "°", radians: "rad" };

export function measurementCsv(
  readings: Readonly<ReturnType<Measurements["readings"]>>,
  { distanceUnit, angleUnit }: MeasureFormat,
): string | null {
  if (!readings.length) return null;
  const lines = ["type,atoms,value,unit"];
  for (const { type, atoms, value } of readings) {
    const unit =
      type === "distance" ? distanceUnits[distanceUnit] : angleUnits[angleUnit];
    // Keep Stage's displayed precision, including any trailing zeros.
    const number = value.replace(unit, "").trimEnd();
    lines.push(`${type},"${atoms.join(", ")}",${number},${unit}`);
  }
  return lines.join("\r\n");
}

const useStyles = makeStyles({
  header: {
    minHeight: "36px",
    paddingInline: tokens.spacingHorizontalS,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  title: { flex: 1, paddingLeft: tokens.spacingHorizontalS },
  actions: { display: "flex", marginInlineStart: "auto" },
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
  if (!app) return null;
  const mode = app.mode;
  const { measurements } = app;
  // Measurements outlive the mode: the panel stays while any remain.
  if (!(mode instanceof MeasureMode) && measurements.items.length === 0) {
    return null;
  }
  const rows = measurements.readings();
  const csv = measurementCsv(rows, measurements.format);

  const copyCsv = async () => {
    if (!csv) return;
    const copied = await copyTextToClipboard(csv);
    app.events.emit(
      "status-message",
      copied
        ? { text: "Measurements copied", type: "success" }
        : {
            text: "Could not copy measurements. Try Download CSV.",
            type: "error",
          },
    );
  };

  const downloadCsv = () => {
    if (!csv) return;
    try {
      downloadBlob(
        new Blob([csv], { type: "text/csv;charset=utf-8" }),
        "measurements.csv",
      );
    } catch {
      app.events.emit("status-message", {
        text: "Could not download measurements.",
        type: "error",
      });
    }
  };
  return (
    <section aria-label="Measurements">
      <header className={styles.header}>
        <Caption1Strong className={styles.title}>Measurements</Caption1Strong>
        <Select
          appearance="underline"
          size="small"
          aria-label="Distance unit"
          value={measurements.format.distanceUnit}
          onChange={(_, data) => {
            measurements.setFormat({
              distanceUnit: data.value as MeasureFormat["distanceUnit"],
            });
          }}
        >
          {Object.entries(distanceUnits).map(([unit, symbol]) => (
            <option key={unit} value={unit}>
              {symbol}
            </option>
          ))}
        </Select>
        <Select
          appearance="underline"
          size="small"
          aria-label="Angle unit"
          value={measurements.format.angleUnit}
          onChange={(_, data) => {
            measurements.setFormat({
              angleUnit: data.value as MeasureFormat["angleUnit"],
            });
          }}
        >
          {Object.entries(angleUnits).map(([unit, symbol]) => (
            <option key={unit} value={unit}>
              {symbol}
            </option>
          ))}
        </Select>
        <div className={styles.actions}>
          <Tooltip content="Copy CSV" relationship="label">
            <Button
              appearance="subtle"
              size="small"
              icon={<CopyRegular />}
              disabled={!csv}
              onClick={copyCsv}
            />
          </Tooltip>
          <Tooltip content="Download CSV" relationship="label">
            <Button
              appearance="subtle"
              size="small"
              icon={<ArrowDownloadRegular />}
              disabled={!csv}
              onClick={downloadCsv}
            />
          </Tooltip>
          <Tooltip content="Clear measurements" relationship="label">
            <Button
              appearance="subtle"
              size="small"
              icon={<DeleteRegular />}
              disabled={!rows.length}
              onClick={() =>
                mode instanceof MeasureMode
                  ? mode.clearAllMeasurements()
                  : measurements.clear()
              }
            />
          </Tooltip>
        </div>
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
