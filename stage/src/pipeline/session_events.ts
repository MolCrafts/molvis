/**
 * What a controller session hears: the events the canvas pushes as
 * `event.<name>` notifications, and which of them this session asked for.
 */

export interface SessionEventInfo {
  readonly name: string;
  readonly description: string;
  /** Sent without asking; the rest need `events.subscribe`. */
  readonly default: boolean;
}

/** Every event the canvas can push, by its wire name without `event.`. */
export const SESSION_EVENTS: readonly SessionEventInfo[] = [
  {
    name: "hello_state",
    description: "Selection, mode and frame when the session connects",
    default: true,
  },
  {
    name: "selection_changed",
    description: "The primary object's selected atom and bond ids",
    default: true,
  },
  {
    name: "mode_changed",
    description: "The interaction mode",
    default: true,
  },
  {
    name: "frame_changed",
    description: "The current frame index and the trajectory length",
    default: true,
  },
  {
    name: "status_message",
    description: "A status-bar message and its level",
    default: true,
  },
  {
    name: "pipeline_changed",
    description:
      "A modifier added, removed, moved, rescoped or reowned, or the list cleared or restored",
    default: true,
  },
  {
    name: "data_source_added",
    description: "A data source joined the pipeline",
    default: true,
  },
  {
    name: "data_source_removed",
    description: "A data source left the pipeline",
    default: true,
  },
  {
    name: "object_added",
    description: "A molecular object joined the scene",
    default: true,
  },
  {
    name: "object_removed",
    description: "A molecular object left the scene",
    default: true,
  },
  {
    name: "history_changed",
    description: "Whether undo and redo are available",
    default: true,
  },
  {
    name: "camera_changed",
    description: "The camera pose, on every view change (many per second)",
    default: false,
  },
];

const NAMES = SESSION_EVENTS.map((event) => event.name);

/**
 * The names `pattern` stands for: one event name, or a prefix ending in
 * `*` (`pipeline_*`, `*`). Throws when it names no event.
 */
function expand(pattern: string): string[] {
  const names = pattern.endsWith("*")
    ? NAMES.filter((name) => name.startsWith(pattern.slice(0, -1)))
    : NAMES.filter((name) => name === pattern);
  if (names.length === 0) {
    throw new Error(`no event matches '${pattern}'`);
  }
  return names;
}

/** The events one session receives; it starts with every default event. */
export class SessionEventFilter {
  private readonly enabled = new Set(
    SESSION_EVENTS.filter((event) => event.default).map((event) => event.name),
  );

  /** Whether `name` (without `event.`) goes to the session. */
  accepts(name: string): boolean {
    return this.enabled.has(name);
  }

  /** Receive every event the patterns name. Throws on an unknown pattern. */
  subscribe(patterns: readonly string[]): string[] {
    const names = patterns.flatMap(expand);
    for (const name of names) this.enabled.add(name);
    return this.list();
  }

  /** Stop the events the patterns name. Throws on an unknown pattern. */
  unsubscribe(patterns: readonly string[]): string[] {
    const names = patterns.flatMap(expand);
    for (const name of names) this.enabled.delete(name);
    return this.list();
  }

  /** The events the session receives, in catalog order. */
  list(): string[] {
    return NAMES.filter((name) => this.enabled.has(name));
  }
}
