import type { RsbuildConfig } from "@rslib/core";

/**
 * Fluent icons the packages write as `new URL("…svg?inline", import.meta.url)`
 * are built into the library as data URIs, so a host needs no SVG loader:
 * unbundled, Rslib would externalize the request (`import * as … from
 * "…svg?inline"`) and hand the namespace object to `new URL`, so these
 * requests stay in the build.
 */
export const inlineIconRequest = (
  { request }: { request?: string },
  callback: (error?: Error, result?: false) => void,
): void =>
  /\.svg\?inline$/.test(request ?? "")
    ? callback(undefined, false)
    : callback();

/**
 * Rslib 1 compiles `new URL(…, import.meta.url)` with parser.url
 * "new-url-relative", which panics in Rspack for an inline asset
 * (web-infra-dev/rspack#17696) and fails for a URL in tree-shaken code
 * (web-infra-dev/rspack#17697). "relative" builds both; drop this once
 * those are fixed.
 */
export const relativeNewUrls: NonNullable<
  NonNullable<RsbuildConfig["tools"]>["bundlerChain"]
> = (chain) => {
  chain.module.rule("rslib:new-url").parser({ url: "relative" });
};
