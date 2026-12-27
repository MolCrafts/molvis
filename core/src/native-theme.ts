import { type Theme, themes } from "./theme";

/** Keep the native subtree and its canvas in the surrounding workbench's mode. */
export function observeNativeTheme(
  root: HTMLElement,
  onChange?: (theme: Theme) => void,
): () => void {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const abort = new AbortController();
  void import("@fluentui/web-components/theme/set-theme.js").then(
    ({ setTheme }) => {
      if (abort.signal.aborted) return;
      const apply = () => {
        const scheme = getComputedStyle(root).colorScheme;
        const dark = scheme === "dark" || (scheme !== "light" && media.matches);
        const theme = dark ? "dark" : "light";
        root.style.setProperty("--molvis-mark-color-scheme", theme);
        setTheme(themes[theme], root);
        onChange?.(theme);
      };
      window.addEventListener("molvis:theme-change", apply, {
        signal: abort.signal,
      });
      media.addEventListener("change", apply, { signal: abort.signal });
      apply();
    },
  );
  return () => abort.abort();
}
