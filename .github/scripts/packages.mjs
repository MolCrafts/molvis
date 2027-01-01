// The npm workspaces as a graph: what each one uses, and what a branch can break.
//
//   packages.mjs graph   fail when a package uses another one that its package.json
//                        does not name, or when packages use each other in a circle
//   packages.mjs test    typecheck and test the packages that differ from the remote's
//                        `dev`, uncommitted changes included, and every package that
//                        uses one of them; on GitHub, all
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 64e6 })
    .split("\n")
    .filter(Boolean);
const manifest = (directory) =>
  JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));

const directories = manifest(".").workspaces;
const packages = new Map(directories.map((d) => [d, manifest(d)]));
const directoryOf = new Map([...packages].map(([d, p]) => [p.name, d]));
const uses = new Map(
  [...packages].map(([directory, p]) => [
    directory,
    new Set(
      Object.keys({
        ...p.dependencies,
        ...p.peerDependencies,
        ...p.devDependencies,
      })
        .map((name) => directoryOf.get(name))
        .filter(Boolean),
    ),
  ]),
);

// A file outside the workspaces that tests of one of them read.
const READ_BY = [["python/src/molvis/commands/", "stage"]];
// Files that no typecheck and no unit test reads.
const UNREAD = /^(docs|python|\.agents|\.vscode|\.devcontainer)\/|\.md$/;

/** The files of other packages that `file` names by a relative path or an import. */
function* references(file) {
  const text = readFileSync(file, "utf8");
  for (const [, name] of text.matchAll(/["'`]((?:\.\.\/)+[\w@./-]+)/g)) {
    const target = path.posix.join(path.posix.dirname(file), name);
    const [directory] = target.split("/");
    if (packages.has(directory)) yield [directory, name];
  }
  for (const [, name] of text.matchAll(
    /(?:from|import|import\(|require\()\s*["']((?:@[\w.-]+\/)?[\w.-]+)/g,
  ))
    if (directoryOf.has(name)) yield [directoryOf.get(name), name];
}

function graphErrors() {
  const errors = [];
  const sources = git("ls-files", "--", ...directories).filter(
    (f) => /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|json)$/.test(f) && existsSync(f),
  );
  if (!sources.length) throw new Error("no source files found");
  for (const file of sources) {
    const [from] = file.split("/");
    for (const [to, name] of references(file))
      if (to !== from && !uses.get(from).has(to))
        errors.push(
          `${file}: uses ${name}, but ${from}/package.json does not name ${packages.get(to).name}`,
        );
  }
  const done = new Set();
  const visit = (directory, trail) => {
    if (trail.includes(directory)) {
      errors.push(
        `circle: ${[...trail.slice(trail.indexOf(directory)), directory].join(" -> ")}`,
      );
      return;
    }
    if (done.has(directory)) return;
    for (const next of uses.get(directory)) visit(next, [...trail, directory]);
    done.add(directory);
  };
  for (const directory of directories) visit(directory, []);
  return errors;
}

/** The files this branch changes; null when that is unknown. */
function changed() {
  const refs = git("for-each-ref", "--format=%(refname)", "refs/remotes/");
  const dev = ["upstream", "origin"]
    .map((remote) => `refs/remotes/${remote}/dev`)
    .find((ref) => refs.includes(ref));
  if (!dev) return null;
  const [base] = git("merge-base", "HEAD", dev);
  return [
    ...git("diff", "--no-renames", "--name-only", base),
    ...git("ls-files", "--others", "--exclude-standard"),
  ];
}

function affected() {
  const files = process.env.CI ? null : changed();
  if (!files) return directories;
  const found = new Set();
  for (const file of files) {
    const [directory] = file.split("/");
    const reader = READ_BY.find(([prefix]) => file.startsWith(prefix));
    if (packages.has(directory)) found.add(directory);
    else if (reader) found.add(reader[1]);
    else if (!UNREAD.test(file)) return directories;
  }
  // A Set visits what is added while it is walked, so users of users come too.
  for (const directory of found)
    for (const [user, used] of uses) if (used.has(directory)) found.add(user);
  return directories.filter((directory) => found.has(directory));
}

/** Run one script of a package; its output is printed when it ends. */
function run(script, directory) {
  return new Promise((resolve, reject) => {
    const child = spawn("npm", ["run", script, "-w", directory], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (text) => {
        output += text;
      });
    child.on("error", reject);
    child.on("close", (code) => {
      console.log(`== ${script} ${directory}\n${output}`);
      resolve(code === 0 ? [] : [`${script} ${directory}`]);
    });
  });
}

async function test() {
  const chosen = affected();
  console.log(`packages to check: ${chosen.join(" ") || "none"}`);
  const failed = (
    await Promise.all(chosen.map((d) => run("typecheck", d)))
  ).flat();
  // One after the other: a suite already uses every core.
  for (const directory of chosen)
    failed.push(...(await run("test", directory)));
  return failed.map((name) => `failed: ${name}`);
}

const commands = { graph: graphErrors, test };
const command = commands[process.argv[2]];
if (!command) {
  console.error(`usage: packages.mjs ${Object.keys(commands).join("|")}`);
  process.exit(2);
}
const errors = await command();
for (const error of errors) console.error(error);
process.exit(errors.length ? 1 : 0);
