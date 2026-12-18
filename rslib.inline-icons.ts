import type { RsbuildConfig } from "@rslib/core";

/**
 * Fluent icons the packages write as `new URL("…svg?inline", import.meta.url)`
 * are built into the library as data URIs, so a host needs no SVG loader.
 *
 * Unbundled, Rslib would externalize the request (`import * as … from
 * "…svg?inline"`) and hand the namespace object to `new URL`, so these
 * requests stay in the build. Rslib 1 compiles such URLs with
 * `parser.url: "new-url-relative"`, which panics in Rspack for an inline asset
 * (web-infra-dev/rspack#17696); "relative" inlines the data URI. Drop the
 * parser override once that is fixed.
 */
export const inlineIconRequest = (
  { request }: { request?: string },
  callback: (error?: Error, result?: false) => void,
): void =>
  /\.svg\?inline$/.test(request ?? "")
    ? callback(undefined, false)
    : callback();

export const inlineIconUrls: NonNullable<
  NonNullable<RsbuildConfig["tools"]>["bundlerChain"]
> = (chain) => {
  chain.module.rule("rslib:new-url").parser({ url: "relative" });
};
