import type { MolvisApp } from "../app";
import {
  type ParamFields,
  type ParamValues,
  toJsonSchema,
  validateCall,
} from "../pipeline/param_schema";

/**
 * One thing a caller can do to the app, by name: from RPC, the command
 * palette, a keyboard shortcut or `app.execute`. Its parameters are a
 * {@link ParamFields} schema, checked before `run` sees them and published
 * as JSON Schema by {@link CommandRegistry.describe}.
 */
export interface CommandSpec<R = unknown> {
  /** Dotted, `<group>.<verb>`: `scene.draw_frame`, `camera.fit`. */
  readonly name: string;
  /** Short label for the command palette. */
  readonly title: string;
  /** One sentence for introspection and tooltips. */
  readonly description: string;
  readonly params: ParamFields;
  /**
   * `run` receives the raw params instead of checked ones — only for a
   * plugin's command, whose schema the host does not know.
   */
  readonly unchecked?: boolean;
  /** Key chord that runs it, `Mod` the platform modifier: `Mod+Shift+Z`. */
  readonly shortcut?: string;
  /** Offered in the command palette (it then takes no required param). */
  readonly palette?: boolean;
  /** Whether it can run now (undo with an empty history cannot). */
  available?(app: MolvisApp): boolean;
  run(
    app: MolvisApp,
    params: ParamValues,
    buffers: readonly DataView[],
  ): R | Promise<R>;
}

/**
 * A command result that carries binary buffers beside its JSON: dense
 * columns and images travel on the same buffer channel requests use,
 * instead of as JSON number arrays.
 */
export class BinaryResult {
  constructor(
    readonly result: unknown,
    readonly buffers: ArrayBuffer[],
  ) {}
}

/** A command as {@link CommandRegistry.describe} publishes it. */
export interface CommandDescription {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** JSON Schema of the params object. */
  readonly params: Record<string, unknown>;
  readonly shortcut?: string;
}

/**
 * Every command the app answers to, one entry per name. RPC dispatches
 * through it, `rpc.describe` publishes it, and hosts derive their palettes
 * and bindings from it, so a command exists once.
 */
export class CommandRegistry {
  private readonly specs = new Map<string, CommandSpec>();

  /** Add `spec`; a second command under one name is refused. Returns a remover. */
  register<R>(spec: CommandSpec<R>): () => void {
    if (!/^[a-z][a-z0-9_-]*(\.[A-Za-z0-9_-]+)+$/.test(spec.name)) {
      throw new Error(
        `Command name '${spec.name}' must be dotted, a lowercase group first (group.verb)`,
      );
    }
    if (this.specs.has(spec.name)) {
      throw new Error(`Command '${spec.name}' is already registered`);
    }
    if (
      spec.palette &&
      Object.values(spec.params).some((field) => field.required)
    ) {
      throw new Error(
        `Command '${spec.name}' takes a required param, so the palette cannot run it`,
      );
    }
    this.specs.set(spec.name, spec as CommandSpec);
    return () => {
      if (this.specs.get(spec.name) === spec) this.specs.delete(spec.name);
    };
  }

  /**
   * Run `name` with `params` checked against its schema (defaults filled).
   * Throws a `ParamError` naming every problem before the command runs.
   */
  execute<R = unknown>(
    name: string,
    app: MolvisApp,
    params?: unknown,
    buffers: readonly DataView[] = [],
  ): R | Promise<R> {
    const spec = this.get(name);
    const checked = spec.unchecked
      ? ((params ?? {}) as ParamValues)
      : validateCall(spec.params, params);
    return spec.run(app, checked, buffers) as R | Promise<R>;
  }

  get(name: string): CommandSpec {
    const spec = this.specs.get(name);
    if (!spec) throw new Error(`Unknown command: ${name}`);
    return spec;
  }

  has(name: string): boolean {
    return this.specs.has(name);
  }

  /** Every command name, sorted. */
  list(): string[] {
    return [...this.specs.keys()].sort();
  }

  describe(name: string): CommandDescription {
    const spec = this.get(name);
    return {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      params: spec.unchecked ? { type: "object" } : toJsonSchema(spec.params),
      ...(spec.shortcut ? { shortcut: spec.shortcut } : {}),
    };
  }

  /** {@link describe} for every command, by name. */
  describeAll(): CommandDescription[] {
    return this.list().map((name) => this.describe(name));
  }
}
