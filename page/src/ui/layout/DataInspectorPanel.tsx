import {
  Button,
  Caption1Strong,
  makeStyles,
  mergeClasses,
  shorthands,
  Tab,
  TabList,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Tooltip,
  tokens,
  useId,
} from "@fluentui/react-components";
import { ArrowDownloadRegular, SpinnerIosRegular } from "@fluentui/react-icons";

import {
  type AtomRow,
  type BondColumns,
  type ColumnDescriptor,
  type ColumnSortKeys,
  discoverAtomColumns,
  extractAtomRowsAt,
  extractAtomSortKeys,
  extractBondColumns,
  type Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import {
  compareCellValues,
  downloadInspectorTable,
  filterIndices,
  resolveInspectorRowHeight,
  rowIndexFromContentY,
  type SortSpec,
  sortIndices,
  toggleSort,
} from "@/lib/data-inspector-rows";
import { reportStatus } from "@/lib/status-report";

const useStyles = makeStyles({
  row: {
    padding: 0,
    boxSizing: "border-box",
    position: "relative",
    display: "flex",
    flex: "0 0 auto",
    alignItems: "center",
  },
  button: {
    height: "auto",
    minWidth: "0px",
    flex: "1",
    cursor: "pointer",
    justifyContent: "flex-start",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalXS,
    paddingBlock: tokens.spacingVerticalXS,
    textAlign: "left",
    fontWeight: tokens.fontWeightRegular,
    ":hover": {
      backgroundColor: "transparent",
      color: tokens.colorNeutralForeground1,
    },
  },
  heading: {
    display: "flex",
    height: "36px",
    alignItems: "center",
    paddingInlineStart: tokens.spacingHorizontalL,
  },
  units: {
    marginLeft: "auto",
    minWidth: "0px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    alignSelf: "center",
    paddingInline: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
  },
  number: {
    textAlign: "right",
    justifyContent: "flex-end",
    fontVariantNumeric: "tabular-nums",
  },
  flexible: { flex: "1 0 auto" },
  atomIndex: {
    padding: 0,
    minWidth: "24px",
    minHeight: "24px",
    justifyContent: "flex-end",
    fontVariantNumeric: "tabular-nums",
  },
  button2: { color: tokens.colorNeutralForeground1 },
  row2: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    paddingBlock: tokens.spacingVerticalXXL,
  },
  loader2: {
    height: "16px",
    width: "16px",
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    color: tokens.colorNeutralForeground2,
  },
  column: {
    height: "100%",
    display: "flex",
    flexDirection: "column",
    gap: 0,
  },
  content: { flex: "1", minHeight: "0px", marginTop: 0 },
  scrollArea: { height: "100%", overflow: "auto" },
  row3: {
    position: "sticky",
    top: "0px",
    zIndex: "10",
    display: "flex",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    backgroundColor: tokens.colorNeutralBackground1,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
  },
  content2: {
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalM,
  },
  button3: {
    borderInlineWidth: 0,
    columnGap: 0,
    display: "flex",
    height: "auto",
    width: "100%",
    cursor: "pointer",
    justifyContent: "flex-start",
    borderRadius: "0",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    backgroundColor: "transparent",
    paddingInline: 0,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightRegular,
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 40%, transparent)`,
    },
  },
  button4: {
    backgroundColor: `color-mix(in oklab, ${tokens.colorBrandForeground1} 20%, transparent)`,
    color: tokens.colorNeutralForeground1,
  },
  button5: {
    backgroundColor: `color-mix(in oklab, ${tokens.colorBrandForeground1} 15%, transparent)`,
    color: tokens.colorNeutralForeground1,
  },
  row4: {
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingInline: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground2,
  },
  surface: {
    backgroundColor: `color-mix(in oklab, ${tokens.colorBrandForeground1} 5%, transparent)`,
  },
  row5: {
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    alignItems: "center",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalXS,
  },
  row6: {
    display: "flex",
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontFamily: tokens.fontFamilyBase,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(
      `color-mix(in oklab, ${tokens.colorNeutralBackground3} 5%, transparent)`,
    ),
  },
  text2: { justifyContent: "flex-end", color: tokens.colorNeutralForeground2 },
});

interface DataInspectorPanelProps {
  app: Molvis | null;
  filterAtomIds?: Set<number>;
}

const OVERSCAN = 5;
const INDEX_COL_WIDTH = 36;
const DEFAULT_COL_WIDTH = 52;

/** Virtual index column key — sorts by row index, never a data column name. */
const INDEX_KEY = "#";

interface HeaderColumn {
  key: string;
  label: string;
  title?: string;
}

function widthOf(key: string) {
  return key === INDEX_KEY ? INDEX_COL_WIDTH : DEFAULT_COL_WIDTH;
}

function HeaderCell({
  column,
  width,
  sort,
  onSort,
}: {
  column: HeaderColumn;
  width: number;
  sort: SortSpec | null;
  onSort: () => void;
}) {
  const styles = useStyles();

  const active = sort?.key === column.key;

  return (
    <TableHeaderCell
      className={mergeClasses(
        styles.row,
        column.key === "element" && styles.flexible,
      )}
      style={{ width }}
      sortable
      sortDirection={
        active ? (sort.dir === 1 ? "ascending" : "descending") : undefined
      }
      button={{
        as: "button",
        onClick: onSort,
        title: column.title ?? column.label,
        className: mergeClasses(
          styles.button,
          column.key !== "element" && styles.number,
          active && styles.button2,
        ),
      }}
    >
      {column.label}
    </TableHeaderCell>
  );
}

/**
 * Virtualized atoms/bonds table over LAZY data: only row *indices* are ever
 * held in memory (typed arrays); the visible window is materialized from the
 * frame Block on demand. Filtering and sorting run on deferred values so the
 * canvas selection highlight always paints before the table catches up.
 */
export const DataInspectorPanel: React.FC<DataInspectorPanelProps> = ({
  app,
  filterAtomIds,
}) => {
  const styles = useStyles();
  const id = useId();
  const { running } = usePipelineOperation();

  const [columns, setColumns] = useState<ColumnDescriptor[]>([]);
  const [atomCount, setAtomCount] = useState(0);
  const [bondCols, setBondCols] = useState<BondColumns | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedAtomIds, setSelectedAtomIds] = useState<Set<number>>(
    new Set(),
  );
  const [tab, setTab] = useState("atoms");
  const [atomSort, setAtomSort] = useState<SortSpec | null>(null);
  const [bondSort, setBondSort] = useState<SortSpec | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const [focusedAtom, setFocusedAtom] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const atomRowsWrapRef = useRef<HTMLDivElement>(null);
  const [bondScrollTop, setBondScrollTop] = useState(0);
  const bondContainerRef = useRef<HTMLDivElement>(null);
  // One height drives CSS row style and virtualizer math.
  const rowHeight = useMemo(() => resolveInspectorRowHeight(), []);

  // Selection-driven work renders at deferred priority: the canvas highlight
  // and toolbar chip commit first, the table refilters afterwards.
  const deferredFilterIds = useDeferredValue(filterAtomIds);
  const deferredSelectedIds = useDeferredValue(selectedAtomIds);

  const refresh = useCallback(() => {
    if (!app) return;
    setLoading(true);
    // Double-RAF: the first rAF fires *before* paint, so scheduling the
    // extraction inside a nested rAF lets the spinner actually reach the
    // screen for one frame before the synchronous WASM copies run.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const frame = app.system.frame;
        if (!frame) {
          setColumns([]);
          setAtomCount(0);
          setBondCols(null);
          setLoading(false);
          return;
        }
        const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
        if (atoms && atoms.nRows > 0) {
          setColumns(discoverAtomColumns(atoms));
          setAtomCount(atoms.nRows);
        } else {
          setColumns([]);
          setAtomCount(0);
        }
        setBondCols(extractBondColumns(frame));
        setLoading(false);
      });
    });
  }, [app]);

  useEffect(() => {
    if (!app) return;
    refresh();

    const handleFrameChange = () => refresh();
    const handleSelectionChange = () => {
      const ids = app.world.selectionManager.getSelectedAtomIds();
      setSelectedAtomIds(ids);
    };

    app.events.on("frame-change", handleFrameChange);
    app.world.selectionManager.on("selection-change", handleSelectionChange);

    return () => {
      app.events.off("frame-change", handleFrameChange);
      app.world.selectionManager.off("selection-change", handleSelectionChange);
    };
  }, [app, refresh]);

  const handleAtomRowClick = (atomIndex: number) => {
    setFocusedAtom(atomIndex);
  };

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  };

  const handleBondScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setBondScrollTop(e.currentTarget.scrollTop);
  };

  // ── Atom index pipeline: filter → sort → window ─────────────────

  const atomFilteredIdx = useMemo<Uint32Array | null>(() => {
    if (!deferredFilterIds) return null; // identity — never materialized
    return filterIndices(atomCount, (i) => deferredFilterIds.has(i));
  }, [deferredFilterIds, atomCount]);

  const atomSortKeys = useMemo<ColumnSortKeys | null>(() => {
    if (!app || !atomSort || atomSort.key === INDEX_KEY) return null;
    const col = columns.find((c) => c.name === atomSort.key);
    const block = app.system.frame?.has("atoms")
      ? app.system.frame.get("atoms")
      : undefined;
    if (!col || !block) return null;
    return extractAtomSortKeys(block, col);
  }, [app, atomSort, columns]);

  const atomDisplayIdx = useMemo<Uint32Array | null>(() => {
    if (!atomSort) return atomFilteredIdx;
    const { key, dir } = atomSort;
    if (key === INDEX_KEY) {
      return sortIndices(atomFilteredIdx, atomCount, (a, b) => dir * (a - b));
    }
    if (!atomSortKeys) return atomFilteredIdx;
    const compare =
      atomSortKeys.kind === "numeric"
        ? (a: number, b: number) =>
            compareCellValues(
              atomSortKeys.values[a],
              atomSortKeys.values[b],
              dir,
            ) || a - b
        : (a: number, b: number) =>
            dir *
              atomSortKeys.values[a].localeCompare(atomSortKeys.values[b]) ||
            a - b;
    return sortIndices(atomFilteredIdx, atomCount, compare);
  }, [atomFilteredIdx, atomSort, atomSortKeys, atomCount]);

  const atomDisplayCount = atomDisplayIdx?.length ?? atomCount;
  const atomRowIndexAt = useCallback(
    (visual: number): number => atomDisplayIdx?.[visual] ?? visual,
    [atomDisplayIdx],
  );

  // ── Bond index pipeline (fully columnar) ────────────────────────

  const bondFilteredIdx = useMemo<Uint32Array | null>(() => {
    if (!bondCols || !deferredFilterIds) return null;
    return filterIndices(
      bondCols.count,
      (b) =>
        deferredFilterIds.has(bondCols.i[b]) &&
        deferredFilterIds.has(bondCols.j[b]),
    );
  }, [bondCols, deferredFilterIds]);

  const bondDisplayIdx = useMemo<Uint32Array | null>(() => {
    if (!bondCols || !bondSort) return bondFilteredIdx;
    const { key, dir } = bondSort;
    const keyOf = (b: number): number =>
      key === "i"
        ? bondCols.i[b]
        : key === "j"
          ? bondCols.j[b]
          : key === "ord"
            ? (bondCols.order?.[b] ?? 1)
            : b;
    return sortIndices(
      bondFilteredIdx,
      bondCols.count,
      (a, b) => dir * (keyOf(a) - keyOf(b)) || a - b,
    );
  }, [bondCols, bondFilteredIdx, bondSort]);

  const bondDisplayCount = bondDisplayIdx?.length ?? bondCols?.count ?? 0;

  // A filter with no matching bonds still has a downloadable table header.
  const showBondsTab = (bondCols?.count ?? 0) > 0;
  useEffect(() => {
    if (!showBondsTab && tab === "bonds") setTab("atoms");
  }, [showBondsTab, tab]);

  const atomEmptyTitle = deferredFilterIds ? "No matching atoms" : "No atoms";

  const handleDownload = () => {
    try {
      if (tab === "bonds") {
        if (bondCols)
          downloadInspectorTable({ bonds: bondCols }, bondDisplayIdx);
      } else {
        const frame = app?.system.frame;
        if (!frame?.has("atoms"))
          throw new Error("No atom table in this frame");
        downloadInspectorTable(
          { atoms: frame.get("atoms"), columns },
          atomDisplayIdx,
        );
      }
    } catch (error) {
      reportStatus(
        "Could not download table",
        "error",
        undefined,
        String(error),
      );
    }
  };

  const atomHeaderColumns: HeaderColumn[] = useMemo(
    () => [
      { key: INDEX_KEY, label: INDEX_KEY, title: "Row index" },
      ...columns.map((col) => ({
        key: col.name,
        label: col.name === "element" ? "Element" : col.name,
        title: `${col.name} (${col.dtype})`,
      })),
    ],
    [columns],
  );
  const bondHeaderColumns: HeaderColumn[] = useMemo(
    () => [
      { key: INDEX_KEY, label: INDEX_KEY, title: "Row index" },
      { key: "i", label: "i" },
      { key: "j", label: "j" },
      { key: "ord", label: "ord" },
    ],
    [],
  );

  const atomTableWidth = atomHeaderColumns.reduce(
    (sum, col) => sum + widthOf(col.key),
    0,
  );
  const bondTableWidth = bondHeaderColumns.reduce(
    (sum, col) => sum + widthOf(col.key),
    0,
  );

  /**
   * Row hit-test against the rows wrapper itself (its rect already moves
   * with scroll), so coarse hit targets and the virtualizer stay
   * consistent — and independent of the sticky header height.
   */
  const atomIndexFromPointer = (e: React.MouseEvent<HTMLElement>): number => {
    const wrap = atomRowsWrapRef.current;
    if (!wrap) return -1;
    const contentY = e.clientY - wrap.getBoundingClientRect().top;
    const visualIndex = rowIndexFromContentY(
      contentY,
      rowHeight,
      atomDisplayCount,
    );
    if (visualIndex < 0) return -1;
    return atomRowIndexAt(visualIndex);
  };

  // ── Virtual windows (only these rows are ever materialized) ─────

  const totalHeight = atomDisplayCount * rowHeight;
  const visibleCount = containerRef.current
    ? Math.ceil(containerRef.current.clientHeight / rowHeight)
    : 30;
  const startIdx = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
  const endIdx = Math.min(
    atomDisplayCount,
    startIdx + visibleCount + OVERSCAN * 2,
  );
  const offsetY = startIdx * rowHeight;

  const visibleAtomRows = useMemo<AtomRow[]>(() => {
    if (!app || endIdx <= startIdx) return [];
    if (!app.system.frame?.has("atoms")) return [];
    const block = app.system.frame.get("atoms");
    const indices: number[] = [];
    for (let v = startIdx; v < endIdx; v++) indices.push(atomRowIndexAt(v));
    return extractAtomRowsAt(block, columns, indices);
  }, [app, columns, startIdx, endIdx, atomRowIndexAt]);

  const bondTotalHeight = bondDisplayCount * rowHeight;
  const bondVisibleCount = bondContainerRef.current
    ? Math.ceil(bondContainerRef.current.clientHeight / rowHeight)
    : 30;
  const bondStartIdx = Math.max(
    0,
    Math.floor(bondScrollTop / rowHeight) - OVERSCAN,
  );
  const bondEndIdx = Math.min(
    bondDisplayCount,
    bondStartIdx + bondVisibleCount + OVERSCAN * 2,
  );
  const bondOffsetY = bondStartIdx * rowHeight;
  const visibleBondIndices = useMemo<number[]>(() => {
    const out: number[] = [];
    for (let v = bondStartIdx; v < bondEndIdx; v++) {
      out.push(bondDisplayIdx?.[v] ?? v);
    }
    return out;
  }, [bondStartIdx, bondEndIdx, bondDisplayIdx]);

  const spinner = (
    <div className={styles.row2}>
      <SpinnerIosRegular
        aria-label="Loading table"
        className={styles.loader2}
      />
    </div>
  );

  const headerCells = (
    cols: HeaderColumn[],

    sort: SortSpec | null,
    setSort: React.Dispatch<React.SetStateAction<SortSpec | null>>,
  ) =>
    cols.map((col) => (
      <HeaderCell
        key={col.key}
        column={col}
        width={widthOf(col.key)}
        sort={sort}
        onSort={() => setSort((prev) => toggleSort(prev, col.key))}
      />
    ));

  return (
    <div className={styles.column}>
      <div className={styles.heading}>
        {showBondsTab ? (
          <TabList
            aria-label="Structure data"
            size="small"
            selectedValue={tab}
            onTabSelect={(_, { value }) => setTab(String(value))}
          >
            <Tab
              id={`${id}atoms`}
              aria-controls={`${id}atoms-panel`}
              value="atoms"
            >
              Atoms
            </Tab>
            <Tab
              id={`${id}bonds`}
              aria-controls={`${id}bonds-panel`}
              value="bonds"
            >
              Bonds
            </Tab>
          </TabList>
        ) : (
          <Caption1Strong as="h3" id={`${id}atoms`}>
            Atoms
          </Caption1Strong>
        )}
        <span className={styles.units}>
          {tab === "atoms"
            ? `${atomDisplayCount} / ${atomCount} · Å`
            : `${bondDisplayCount} / ${bondCols?.count ?? 0}`}
        </span>
        <Tooltip content="Download table" relationship="label">
          <Button
            icon={<ArrowDownloadRegular />}
            appearance="subtle"
            size="small"
            disabled={
              loading ||
              running ||
              !app ||
              (tab === "atoms" ? !columns.length : !showBondsTab)
            }
            onClick={handleDownload}
          />
        </Tooltip>
      </div>
      <section
        id={`${id}atoms-panel`}
        aria-labelledby={`${id}atoms`}
        role={showBondsTab ? "tabpanel" : undefined}
        className={styles.content}
        hidden={tab !== "atoms"}
      >
        <div
          ref={containerRef}
          className={styles.scrollArea}
          onScroll={handleScroll}
        >
          <Table
            noNativeElements
            size="small"
            aria-label="Atoms"
            style={{ minWidth: atomTableWidth }}
          >
            <TableHeader className={styles.row3}>
              <TableRow style={{ width: "100%" }}>
                {headerCells(
                  atomHeaderColumns,

                  atomSort,
                  setAtomSort,
                )}
              </TableRow>
            </TableHeader>

            {loading && atomDisplayCount === 0 ? (
              spinner
            ) : atomDisplayCount === 0 ? (
              <div className={styles.content2}>
                <Text weight="semibold">{atomEmptyTitle}</Text>
              </div>
            ) : (
              <TableBody
                ref={atomRowsWrapRef}
                style={{ height: totalHeight, position: "relative" }}
              >
                <div
                  style={{
                    position: "absolute",
                    top: offsetY,
                    left: 0,
                    right: 0,
                  }}
                >
                  {visibleAtomRows.map((row) => (
                    <TableRow
                      key={row.index}
                      className={mergeClasses(
                        styles.button3,
                        focusedAtom === row.index
                          ? styles.button4
                          : deferredSelectedIds.has(row.index)
                            ? styles.button5
                            : undefined,
                      )}
                      style={{ height: rowHeight }}
                      onClick={(e) => {
                        const fromGeom = atomIndexFromPointer(e);
                        handleAtomRowClick(
                          fromGeom >= 0 ? fromGeom : row.index,
                        );
                      }}
                    >
                      <TableCell
                        className={mergeClasses(
                          styles.row4,
                          atomSort?.key === INDEX_KEY
                            ? styles.surface
                            : undefined,
                        )}
                        style={{ width: widthOf(INDEX_KEY) }}
                      >
                        <Button
                          size="small"
                          appearance="subtle"
                          className={styles.atomIndex}
                          aria-label={`Focus atom ${row.index}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleAtomRowClick(row.index);
                          }}
                        >
                          {row.index}
                        </Button>
                      </TableCell>
                      {columns.map((col) => (
                        <TableCell
                          key={col.name}
                          className={mergeClasses(
                            styles.row5,
                            col.name === "element"
                              ? styles.flexible
                              : styles.number,
                            atomSort?.key === col.name
                              ? styles.surface
                              : undefined,
                          )}
                          style={{ width: widthOf(col.name) }}
                        >
                          {row.values.get(col.name) ?? "—"}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </div>
              </TableBody>
            )}
          </Table>
        </div>
      </section>
      {showBondsTab && bondCols && (
        <div
          id={`${id}bonds-panel`}
          aria-labelledby={`${id}bonds`}
          role="tabpanel"
          className={styles.content}
          hidden={tab !== "bonds"}
        >
          <div
            ref={bondContainerRef}
            className={styles.scrollArea}
            onScroll={handleBondScroll}
          >
            <Table
              noNativeElements
              size="small"
              aria-label="Bonds"
              style={{ minWidth: bondTableWidth }}
            >
              <TableHeader className={styles.row3}>
                <TableRow style={{ width: "100%" }}>
                  {headerCells(
                    bondHeaderColumns,

                    bondSort,
                    setBondSort,
                  )}
                </TableRow>
              </TableHeader>

              {bondDisplayCount === 0 && (
                <div className={styles.content2}>
                  <Text weight="semibold">No matching bonds</Text>
                </div>
              )}
              <TableBody
                style={{ height: bondTotalHeight, position: "relative" }}
              >
                <div
                  style={{
                    position: "absolute",
                    top: bondOffsetY,
                    left: 0,
                    right: 0,
                  }}
                >
                  {visibleBondIndices.map((b) => (
                    <TableRow
                      key={b}
                      className={styles.row6}
                      style={{ height: rowHeight }}
                    >
                      {(
                        [
                          [INDEX_KEY, b],
                          ["i", bondCols.i[b]],
                          ["j", bondCols.j[b]],
                          ["ord", bondCols.order?.[b] ?? 1],
                        ] as const
                      ).map(([key, value]) => (
                        <TableCell
                          key={key}
                          className={mergeClasses(
                            styles.row5,
                            styles.number,
                            key === INDEX_KEY ? styles.text2 : undefined,
                            bondSort?.key === key ? styles.surface : undefined,
                          )}
                          style={{ width: widthOf(key) }}
                        >
                          {value}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </div>
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  );
};
