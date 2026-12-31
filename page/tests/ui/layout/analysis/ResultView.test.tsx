import * as fluent from "@fluentui/react-components" with {
  rstest: "importActual",
};
import { downloadBlob } from "@molcrafts/molvis-core/save-file";
import { expect, it, rs } from "@rstest/core";
import { renderToStaticMarkup } from "react-dom/server";
import { reportStatus } from "@/lib/status-report";
import { ResultView } from "../../../../src/ui/layout/analysis/ResultView";

let clickDownload: (() => void) | undefined;

rs.mock("@fluentui/react-components", () => ({
  ...fluent,
  Button: ({
    children,
    onClick,
  }: {
    children: string;
    onClick: () => void;
  }) => {
    if (children === "Download JSON") clickDownload = onClick;
    return children;
  },
}));
rs.mock("@molcrafts/molvis-core/save-file", () => ({ downloadBlob: rs.fn() }));
rs.mock("@/lib/status-report", () => ({ reportStatus: rs.fn() }));

it("downloads all frames from a truncated bar preview and reports failed downloads", async () => {
  const result = [
    { frameIndex: 2, value: { counts: [1, 2] } },
    {
      frameIndex: 5,
      value: { counts: Array.from({ length: 50 }, (_, i) => i) },
    },
  ];
  const html = renderToStaticMarkup(
    <ResultView
      resultKind="barSeries"
      label="Counts"
      payload={result[1].value}
      downloadPayload={result}
    />,
  );
  expect(html).toContain("showing 40 of 50");
  if (!clickDownload) throw new Error("Missing Download JSON button");
  clickDownload();
  const [blob, name] = rs.mocked(downloadBlob).mock.calls[0];
  expect(name).toBe("compute.json");
  expect(JSON.parse(await blob.text())).toEqual(result);

  rs.mocked(downloadBlob).mockImplementationOnce(() => {
    throw new Error("Download blocked");
  });
  clickDownload();
  expect(reportStatus).toHaveBeenCalledWith(
    expect.any(String),
    "error",
    undefined,
    "Download blocked",
  );
});
