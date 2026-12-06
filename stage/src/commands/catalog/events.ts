import type { MolvisApp } from "../../app";
import { ParamError, type ParamSpec } from "../../pipeline/param_schema";
import {
  SESSION_EVENTS,
  type SessionEventFilter,
} from "../../pipeline/session_events";
import type { CommandSpec } from "../registry";

const PATTERNS: ParamSpec = {
  kind: "list",
  label: "Events",
  description: "Event names without `event.`, or prefixes ending in `*`",
  default: [],
  required: true,
  item: { kind: "string", label: "Event", default: "" },
};

function sessionEvents(app: MolvisApp): SessionEventFilter {
  const session = app.modifierPipeline.session();
  if (!session) throw new Error("no controller session is connected");
  return session.events;
}

/** `change` applied to the session's filter; an unknown name is the caller's. */
function changeFilter(
  app: MolvisApp,
  patterns: readonly string[],
  change: "subscribe" | "unsubscribe",
): { events: string[] } {
  const filter = sessionEvents(app);
  try {
    return { events: filter[change](patterns) };
  } catch (error) {
    throw new ParamError([`events: ${(error as Error).message}`]);
  }
}

export const EVENT_COMMANDS: readonly CommandSpec[] = [
  {
    name: "events.list",
    title: "List events",
    description:
      "Every event the canvas can push, whether it is sent by default and whether this session receives it",
    params: {},
    run: (app) => {
      const filter = app.modifierPipeline.session()?.events;
      return {
        events: SESSION_EVENTS.map((event) => ({
          ...event,
          enabled: filter ? filter.accepts(event.name) : event.default,
        })),
      };
    },
  },
  {
    name: "events.subscribe",
    title: "Subscribe to events",
    description:
      "Receive the named events too; answers with every event this session receives",
    params: { events: PATTERNS },
    run: (app, p) => changeFilter(app, p.events as string[], "subscribe"),
  },
  {
    name: "events.unsubscribe",
    title: "Unsubscribe from events",
    description:
      "Stop the named events; answers with every event this session still receives",
    params: { events: PATTERNS },
    run: (app, p) => changeFilter(app, p.events as string[], "unsubscribe"),
  },
];
