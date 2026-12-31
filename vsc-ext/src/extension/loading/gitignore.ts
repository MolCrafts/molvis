/**
 * `.gitignore` matching for the Files tree.
 *
 * Kept free of `vscode` (and of the stage package) so the mocha unit runner
 * can load it as CommonJS — the same constraint that keeps `molecularMatch`'s
 * extension list local.
 *
 * This is git's pattern language, not a glob library: a pattern with no slash
 * matches a name at any depth, one with a slash is anchored to the directory
 * holding the `.gitignore`, a trailing slash restricts it to directories, and
 * a leading `!` un-ignores. Rules read in order and the **last** match wins,
 * which is what makes `!keep.me` after `*.log` work.
 *
 * What it deliberately does not do: `.git/info/exclude`, the global
 * `core.excludesFile`, or `$GIT_DIR/info/sparse-checkout`. A tree view that
 * hides a directory the user can see in the Explorer is worse than one that
 * shows a directory git happens to ignore, so the scope stops at the files
 * that sit in the worktree next to what they describe.
 */

/** One parsed `.gitignore` line, anchored to the directory that declared it. */
export interface IgnoreRule {
  /** `!pattern` — a match un-ignores instead of ignoring. */
  readonly negated: boolean;
  /** `pattern/` — matches directories only. */
  readonly dirOnly: boolean;
  /** Directory the declaring `.gitignore` sits in, workspace-relative (`""` at the root). */
  readonly base: string;
  matches(path: string): boolean;
  /** The line as written, for debugging a surprising hide. */
  readonly source: string;
}

const star = Symbol("*");
const globstar = Symbol("**");
const directories = Symbol("**/");
type Token =
  | string
  | RegExp
  | typeof star
  | typeof globstar
  | typeof directories;

function compilePattern(body: string, anchored: boolean): Token[] | undefined {
  const tokens: Token[] = anchored ? [] : [directories];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\") {
      i++;
      if (i === body.length) return undefined;
      tokens.push(body[i]);
    } else if (c === "*") {
      if (body[i + 1] !== "*") {
        tokens.push(star);
      } else {
        while (body[i + 1] === "*") i++;
        if (body[i + 1] === "/") {
          i++;
          tokens.push(directories);
        } else {
          tokens.push(globstar);
        }
      }
    } else if (c === "?") {
      tokens.push(/[^/]/);
    } else if (c === "[") {
      let j = i + 1;
      const negate = body[j] === "!" || body[j] === "^";
      if (negate) j++;
      let set = "";
      for (; j < body.length; j++) {
        if (body[j] === "]" && set) break;
        if (body[j] === "\\" && j + 1 < body.length) {
          // A quoted letter is literal even when JS gives it a meaning (e.g. \d).
          j++;
          set += `\\u${body.charCodeAt(j).toString(16).padStart(4, "0")}`;
        } else {
          set += body[j] === "]" ? "\\]" : body[j];
        }
      }
      if (j === body.length) {
        tokens.push("[");
        continue;
      }
      try {
        tokens.push(new RegExp(`[${negate ? "^" : ""}${set}]`));
      } catch {
        // A reversed range invalidates only this rule.
        return undefined;
      }
      i = j;
    } else {
      tokens.push(c);
    }
  }
  return tokens;
}

/**
 * reachable[i] means the tokens so far match the first i characters.
 * Each token visits each position at most once, regardless of how many ways
 * the stars could divide the same name.
 */
function matchesPath(tokens: readonly Token[], path: string): boolean {
  const reachable = new Uint8Array(path.length + 1);
  reachable[0] = 1;
  for (const token of tokens) {
    const start = reachable.indexOf(1);
    if (start < 0) return false;
    if (token === directories) {
      // Skip zero or more whole directories.
      for (let i = start; i < path.length; i++) {
        if (path[i] === "/") reachable[i + 1] = 1;
      }
    } else if (token === star || token === globstar) {
      for (let i = start; i < path.length; i++) {
        if (reachable[i] && (token === globstar || path[i] !== "/")) {
          reachable[i + 1] = 1;
        }
      }
    } else {
      // Walk backwards so a literal or class consumes exactly one character.
      for (let i = path.length - 1; i >= start; i--) {
        if (!reachable[i]) {
          reachable[i + 1] = 0;
          continue;
        }
        const match =
          typeof token === "string"
            ? path[i] === token
            : path[i] !== "/" && token.test(path[i]);
        reachable[i + 1] = Number(match);
      }
      reachable[start] = 0;
    }
  }
  // A matching directory covers all its descendants.
  return reachable.some(
    (hit, i) => !!hit && (i === path.length || path[i] === "/"),
  );
}

/**
 * Parse the text of one `.gitignore`. `base` is the directory it sits in,
 * workspace-relative and separator-free at the root (`""`, `"src"`, `"a/b"`).
 */
export function parseGitignore(text: string, base = ""): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^﻿/, "");
    if (line.startsWith("#")) continue;
    // Skip quoted pairs so only unescaped trailing spaces are discarded.
    let end = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "\\") i++;
      else if (line[i] === " ") continue;
      end = i + 1;
    }
    let body = line.slice(0, end);

    const negated = body.startsWith("!");
    if (negated) body = body.slice(1);
    const dirOnly = body.endsWith("/");
    if (dirOnly) body = body.slice(0, -1);
    if (!body) continue;

    // A slash anywhere but the end anchors the pattern to `base`.
    const anchored = body.includes("/");
    if (body.startsWith("/")) body = body.slice(1);
    const tokens = compilePattern(body, anchored);
    if (!tokens) continue;

    rules.push({
      negated,
      dirOnly,
      base,
      matches: (path) => matchesPath(tokens, path),
      source: line,
    });
  }
  return rules;
}

/**
 * The rules in force at one point in the tree.
 *
 * Immutable and cheap to extend: descending a directory produces a new stack
 * carrying that directory's `.gitignore` on top, so a tree that is walked
 * lazily never has to re-read an ancestor.
 */
export class IgnoreStack {
  private constructor(private readonly rules: readonly IgnoreRule[]) {}

  static empty(): IgnoreStack {
    return new IgnoreStack([]);
  }

  /** A new stack with `text`'s rules, declared in the directory `base`. */
  extend(base: string, text: string): IgnoreStack {
    const added = parseGitignore(text, base);
    return added.length === 0
      ? this
      : new IgnoreStack([...this.rules, ...added]);
  }

  get size(): number {
    return this.rules.length;
  }

  /**
   * Whether `relPath` (workspace-relative, `/`-separated, no leading slash) is
   * ignored. Later rules win, so a negation only has to come after the rule it
   * undoes — exactly git's precedence.
   */
  ignores(relPath: string, isDir: boolean): boolean {
    let ignored = false;
    for (const rule of this.rules) {
      if (rule.dirOnly && !isDir) continue;
      const scoped = scopeTo(rule.base, relPath);
      if (scoped === undefined) continue;
      if (rule.matches(scoped)) ignored = !rule.negated;
    }
    return ignored;
  }
}

/** `relPath` seen from `base`, or `undefined` when it is not under it. */
function scopeTo(base: string, relPath: string): string | undefined {
  if (base === "") return relPath;
  const prefix = `${base}/`;
  return relPath.startsWith(prefix) ? relPath.slice(prefix.length) : undefined;
}
