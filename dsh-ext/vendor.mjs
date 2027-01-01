#!/usr/bin/env node
/**
 * Put a MolVis viewer build into `viewer/dist/`.
 *
 *   node vendor.mjs               the npm release named in package.json `molvis.viewer`
 *   node vendor.mjs --from ../stage-viewer/dist  this checkout's own build
 *   node vendor.mjs --if-missing  do nothing when a build is already there
 *
 * Only the self-contained CDN build is copied (`main.js`, its `1~*` chunks and
 * `static/`). The unbundled `element.js` files need the engine packages and
 * are left out, which is why this is a copy and not an npm dependency: the
 * release declares the engine as a peer, and installing it would pull Babylon
 * into every DSH profile.
 *
 * MolVis names its chunks `1~<name>.js`, where `<name>` can hold a `~` too.
 * DSH Connection accepts only `[A-Za-z0-9_$.-]` in a route segment, so each
 * chunk is stored with `-` for every `~` and the `./1~` import specifiers are
 * rewritten to match.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const target = join(root, "viewer", "dist");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const args = process.argv.slice(2);

if (args.includes("--if-missing") && existsSync(join(target, "main.js")))
  process.exit(0);

function copyBuild(dist, source) {
  if (!existsSync(join(dist, "main.js")))
    throw new Error(
      `vendor: ${dist} has no main.js; build MolVis's stage-viewer first`,
    );
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(dist, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "static")
        cpSync(join(dist, entry.name), join(target, entry.name), {
          recursive: true,
        });
    } else if (entry.name === "main.js" || entry.name.startsWith("1~")) {
      const name = entry.name.replaceAll("~", "-");
      if (!name.endsWith(".js"))
        cpSync(join(dist, entry.name), join(target, name));
      else
        writeFileSync(
          join(target, name),
          readFileSync(join(dist, entry.name), "utf8").replace(
            /(["'`])\.\/1~[^"'`]*/g,
            (specifier) => specifier.replaceAll("~", "-"),
          ),
        );
    }
  }
  const stale = readdirSync(target).filter(
    (name) =>
      name.endsWith(".js") &&
      /["'`]\.\/1~/.test(readFileSync(join(target, name), "utf8")),
  );
  if (stale.length > 0)
    throw new Error(
      `vendor: ${stale.join(", ")} still import a \`1~\` chunk; the MolVis build changed its chunk layout`,
    );
  writeFileSync(join(target, "SOURCE.txt"), `${source}\n`);
  console.log(`vendor: ${source} -> ${target}`);
}

const from = args.indexOf("--from");
if (from !== -1) {
  const dist = resolve(args[from + 1] ?? "");
  copyBuild(dist, `local build ${dist}`);
} else {
  const spec = manifest.molvis.viewer;
  const work = mkdtempSync(join(tmpdir(), "dsh-molvis-"));
  try {
    const [{ filename }] = JSON.parse(
      execFileSync(
        "npm",
        [
          "pack",
          spec,
          "--json",
          "--ignore-scripts",
          "--pack-destination",
          work,
        ],
        { encoding: "utf8" },
      ),
    );
    execFileSync("tar", ["-xzf", join(work, filename), "-C", work]);
    copyBuild(join(work, "package", "dist"), spec);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
