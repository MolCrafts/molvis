import { Command as CoreCommand } from "@molcrafts/molvis-core/command";
import type { MolvisApp } from "../app";

export type {
  CommandHost,
  HistoryChange,
} from "@molcrafts/molvis-core/command";

/**
 * Stage's binding of the engine-neutral {@link CoreCommand}.
 *
 * Every command in this package acts on the same app, so the app type is
 * fixed once here rather than repeated at ~40 declaration and return-type
 * annotations. `sketch` binds the same base to its own board.
 */
export abstract class Command<TResult = unknown> extends CoreCommand<
  MolvisApp,
  TResult
> {}
