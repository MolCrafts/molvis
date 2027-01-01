import type { Logger } from "./types";

/** Validate the VS Code array. The page owns plugin source resolution. */
export function parsePluginSources(
  value: unknown,
  logger: Pick<Logger, "info">,
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    logger.info(
      "Ignoring molvis.plugins. Expected an array of plugin sources.",
    );
    return [];
  }

  const sources = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const source = typeof entry === "string" ? entry.trim() : "";
    if (source) {
      sources.add(source);
    } else {
      logger.info(
        `Ignoring molvis.plugins[${index}] = ${JSON.stringify(entry)}. Expected a non-empty string.`,
      );
    }
  }
  return [...sources];
}
