import type { Frame } from "@molcrafts/molvis-stage";
import {
  fetchPubChem3DFrame,
  inferFormatFromFilename,
  isBinaryFormat,
  readFrames,
  toIoError,
} from "@molcrafts/molvis-stage/io";
import {
  fetchStructureFile,
  normalizePdbId,
  rcsbPdbUrl,
} from "../../../lib/open-structure";

interface SourceOption {
  value: string;
  label: string;
  placeholder: string;
  idLabel: string;
  fetchFrame?: (query: string, fetchImpl: typeof fetch) => Promise<Frame>;
}

async function readStructure(file: File): Promise<Frame> {
  // The RCSB download may have fallen back from PDB to mmCIF.
  const [frame, ...others] = readFrames(await file.text(), file.name);
  for (const other of others) other.free();
  if (!frame?.has("atoms") || !frame.get("atoms").nRows) {
    frame?.free();
    throw new Error("No atoms found in the first model");
  }
  return frame;
}

async function fetchPdb(
  query: string,
  fetchImpl: typeof fetch,
): Promise<Frame> {
  // normalizePdbId uppercases first, which can turn non-ASCII input into a valid ID.
  const id = /^[A-Za-z0-9]+$/.test(query) ? normalizePdbId(query) : null;
  if (!id) throw new Error("Enter a four-character PDB ID such as 1CRN");
  return readStructure(
    await fetchStructureFile(rcsbPdbUrl(id), `${id}.pdb`, fetchImpl),
  );
}

async function fetchUrl(
  query: string,
  fetchImpl: typeof fetch,
): Promise<Frame> {
  const url = new URL(query);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Enter an HTTP or HTTPS structure URL");
  }
  const filename = decodeURIComponent(url.pathname.split("/").pop() ?? "");
  const format = inferFormatFromFilename(filename);
  if (!format) {
    throw new Error("Unknown structure file format");
  }
  if (isBinaryFormat(format)) {
    throw new Error("Enter a URL to a text structure file");
  }
  return readStructure(await fetchStructureFile(query, filename, fetchImpl));
}

// UniProt's six- and ten-character accessions, optionally with an isoform.
const UNIPROT_ACCESSION =
  /^(?:[OPQ]\d[A-Z0-9]{3}\d|[A-NR-Z]\d(?:[A-Z][A-Z0-9]{2}\d){1,2})(?:-[1-9]\d*)?$/i;

async function fetchAlphaFold(
  query: string,
  fetchImpl: typeof fetch,
): Promise<Frame> {
  if (!UNIPROT_ACCESSION.test(query)) {
    throw new Error("Enter a UniProt accession such as P69905");
  }
  const id = query.toUpperCase();
  const response = await fetchImpl(
    `https://alphafold.ebi.ac.uk/api/prediction/${id}`,
    {
      credentials: "omit",
      headers: { Accept: "application/json" },
    },
  );
  if (!response.ok) {
    throw new Error(`AlphaFold DB lookup failed (HTTP ${response.status})`);
  }
  const predictions = await response.json();
  const model = predictions?.[0];
  const url = model?.pdbUrl || model?.cifUrl;
  if (typeof url !== "string" || !url) {
    throw new Error("No AlphaFold DB model found");
  }
  return fetchUrl(url, fetchImpl);
}

export const SOURCES: SourceOption[] = [
  {
    value: "pubchem",
    label: "PubChem",
    placeholder: "aspirin or 2244",
    idLabel: "Name/CID",
    fetchFrame: (query) => fetchPubChem3DFrame(query),
  },
  {
    value: "pdb",
    label: "PDB",
    placeholder: "1tqn",
    idLabel: "PDB Id",
    fetchFrame: fetchPdb,
  },
  {
    value: "pdb-ihm",
    label: "PDB-IHM",
    placeholder: "",
    idLabel: "PDB-IHM Id",
  },
  {
    value: "swiss-model",
    label: "SWISS-MODEL",
    placeholder: "",
    idLabel: "UniProt Id",
  },
  {
    value: "alphafold",
    label: "AlphaFold DB",
    placeholder: "P69905",
    idLabel: "UniProt accession",
    fetchFrame: fetchAlphaFold,
  },
  {
    value: "model-archive",
    label: "Model Archive",
    placeholder: "",
    idLabel: "Ma Id",
  },
  {
    value: "url",
    label: "URL",
    placeholder: "https://…",
    idLabel: "URL",
    fetchFrame: fetchUrl,
  },
];

/** Transfer one placement template to Edit mode only after a successful read. */
export async function downloadStructure(
  source: SourceOption,
  query: string,
  onFrameFetched: (frame: Frame) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const input = query.trim();
  if (!source.fetchFrame) throw new Error(`${source.label} is unavailable`);
  if (!input) throw new Error(`Enter a ${source.idLabel}`);
  let frame: Frame;
  try {
    frame = await source.fetchFrame(input, fetchImpl);
  } catch (error) {
    throw toIoError(error, `${source.label} "${input}"`);
  }
  onFrameFetched(frame);
}
