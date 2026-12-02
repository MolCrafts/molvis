import type { RsbuildPlugin } from "@rsbuild/core";

/** Standalone browser entries must resolve the native hosts' icon URLs during bundling. */
export const nativeIconAssets: RsbuildPlugin = {
  name: "molvis-native-icon-assets",
  setup(api) {
    api.modifyBundlerChain((chain) => {
      chain.module
        .rule("native-icon-urls")
        .test(
          /(?:[/\\]core[/\\](?:src|dist)[/\\](?:element_picker|native-chrome)|[/\\](?:sketch|stage)[/\\](?:src|dist)[/\\]ui[/\\].*|[/\\]sketch-viewer[/\\](?:src|dist)[/\\]python[/\\].*)\.[jt]s$/,
        )
        .parser({ url: true, importMeta: true });
    });
  },
};
