/**
 * State a plugin keeps in a project: each provider saves a JSON value under
 * its namespaced id and gets it back when a project loads.
 */

export interface ProjectStateProvider {
  /** Namespaced id (`plugin.<pluginId>.<name>`): the key in `plugins`. */
  readonly id: string;
  /** The current state as plain JSON; `undefined` saves nothing. */
  save(): unknown;
  /**
   * Apply `state` after the scene, overlays and measurements are restored.
   * `undefined` when the project holds none: return to an empty state.
   */
  restore(state: unknown): void | Promise<void>;
}

const providers = new Map<string, ProjectStateProvider>();

/** Add `provider`; the returned function removes it. */
export function registerProjectState(
  provider: ProjectStateProvider,
): () => void {
  if (providers.has(provider.id)) {
    throw new Error(`Project state '${provider.id}' is already registered`);
  }
  providers.set(provider.id, provider);
  return () => {
    if (providers.get(provider.id) === provider) providers.delete(provider.id);
  };
}

export function listProjectStates(): readonly ProjectStateProvider[] {
  return [...providers.values()];
}

/** Every provider's saved state, by id; providers saving nothing are left out. */
export function captureProjectStates(): Record<string, unknown> {
  const saved: Record<string, unknown> = {};
  for (const provider of providers.values()) {
    const state = provider.save();
    if (state !== undefined) saved[provider.id] = state;
  }
  return saved;
}

/** Hand every provider its state; warn about state no provider claims. */
export async function restoreProjectStates(
  saved: Readonly<Record<string, unknown>>,
): Promise<void> {
  for (const id of Object.keys(saved)) {
    if (!providers.has(id)) {
      console.warn(
        `[molvis.project] state "${id}" belongs to a plugin that is not loaded — skipping it`,
      );
    }
  }
  for (const provider of [...providers.values()]) {
    await provider.restore(saved[provider.id]);
  }
}
