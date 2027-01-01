import type { IgnoreStack } from "./gitignore";
import { IGNORED_DIRECTORY_NAMES, isMolecularPath } from "./molecularMatch";
import { mrecStoreRootPath } from "./pathUtils";
import { FILE_TYPE_DIRECTORY } from "./zarrDirectoryReaderCore";

const FILES_PER_PAGE = 2000;
const collator = new Intl.Collator("en");

function byName(a: string, b: string): number {
  // Distinct filenames can collate equally (e.g. composed and decomposed é).
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Keep every navigable folder. Only molecular leaves are paged. */
export function listFilesTreeDirectory(
  entries: readonly [string, number][],
  ignores: IgnoreStack,
  dirRel: string,
) {
  const dirs: string[] = [];
  const files: string[] = [];
  for (const [name, type] of entries) {
    const rel = dirRel ? `${dirRel}/${name}` : name;
    if ((type & FILE_TYPE_DIRECTORY) !== 0) {
      if (IGNORED_DIRECTORY_NAMES.has(name) || ignores.ignores(rel, true)) {
        continue;
      }
      if (mrecStoreRootPath(name)) {
        files.push(name);
      } else {
        dirs.push(name);
      }
    } else if (isMolecularPath(name) && !ignores.ignores(rel, false)) {
      files.push(name);
    }
  }

  dirs.sort(byName);
  files.sort(byName);
  const pages = [];
  for (
    let start = FILES_PER_PAGE;
    start < files.length;
    start += FILES_PER_PAGE
  ) {
    pages.push({ start, names: files.slice(start, start + FILES_PER_PAGE) });
  }
  return {
    dirs,
    files: files.slice(0, FILES_PER_PAGE),
    hidden: Math.max(0, files.length - FILES_PER_PAGE),
    pages,
  };
}
