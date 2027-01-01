/**
 * JSON-RPC router: dispatches inbound requests from a controller (Python,
 * an agent, a host) into the app's {@link commands}. It owns the framing —
 * parsing, the disabled-session answer, error codes — and nothing else:
 * every method, its params schema and its handler live in the registry.
 */

import type { MolvisApp } from "../../app";
import { commands } from "../../commands/catalog";
import { BinaryResult } from "../../commands/registry";
import { ParamError } from "../../pipeline/param_schema";
import { FramePayloadError } from "./serialization";
import type { JsonRPCRequest, RPCResponseEnvelope } from "./types";
import { createErrorResponse, createSuccessResponse } from "./types";

enum JsonRPCErrorCode {
  ParseError = -32700,
  InvalidRequest = -32600,
  MethodNotFound = -32601,
  InvalidParams = -32602,
  InternalError = -32603,
}

class RPCError extends Error {
  constructor(
    readonly code: JsonRPCErrorCode,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RPCError";
  }
}

export class RPCRouter {
  constructor(private readonly app: MolvisApp) {}

  async execute(
    request: unknown,
    buffers: DataView[] = [],
  ): Promise<RPCResponseEnvelope> {
    let parsed: JsonRPCRequest;
    try {
      parsed = parseRequest(request);
    } catch (error) {
      const rpc =
        error instanceof RPCError
          ? error
          : new RPCError(
              JsonRPCErrorCode.InvalidRequest,
              error instanceof Error ? error.message : String(error),
            );
      return {
        content: createErrorResponse(null, rpc.code, rpc.message, rpc.data),
      };
    }
    const { id, method } = parsed;
    const fail = (code: JsonRPCErrorCode, message: string, data?: unknown) => ({
      content: createErrorResponse(id, code, message, data),
    });

    // A disabled session answers; it never goes quiet. Half the catalog is
    // request/response (`snapshot.take`, `scene.export_frame`, `state.get`),
    // and the caller blocks on those — dropping the request silently reads as
    // a dead network instead of a switch the operator flipped.
    const session = this.app.modifierPipeline?.session();
    if (session && !session.enabled) {
      return fail(
        JsonRPCErrorCode.InvalidRequest,
        `Session '${session.id}' is disabled; re-enable it in the pipeline to accept '${method}'`,
      );
    }
    if (!commands.has(method)) {
      return fail(
        JsonRPCErrorCode.MethodNotFound,
        `Method not found: ${method}`,
      );
    }

    // Only an omitted params object means "use defaults": scene.new_frame,
    // say, defaults to clearing the scene.
    if (Object.prototype.toString.call(parsed.params) !== "[object Object]") {
      return fail(
        JsonRPCErrorCode.InvalidParams,
        `${method} params must be an object`,
      );
    }

    try {
      const result = await commands.execute(
        method,
        this.app,
        parsed.params,
        buffers,
      );
      if (result instanceof BinaryResult) {
        return {
          content: createSuccessResponse(id, result.result),
          buffers: result.buffers,
        };
      }
      return { content: createSuccessResponse(id, result) };
    } catch (error) {
      if (error instanceof ParamError) {
        return fail(
          JsonRPCErrorCode.InvalidParams,
          `${method}: ${error.message}`,
          { problems: error.problems },
        );
      }
      if (error instanceof FramePayloadError) {
        // A malformed molecular payload is the producer's bug; report it as
        // invalid params with the block.column path the codec identified.
        return fail(
          JsonRPCErrorCode.InvalidParams,
          error.message,
          error.path ? { path: error.path } : undefined,
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `RPC execution failed [${method}]: ${message}`,
        error instanceof Error ? (error.stack ?? error) : error,
      );
      return fail(JsonRPCErrorCode.InternalError, message);
    }
  }
}

function parseRequest(request: unknown): JsonRPCRequest {
  let candidate = request;
  if (typeof request === "string") {
    try {
      candidate = JSON.parse(request) as unknown;
    } catch (error) {
      throw new RPCError(
        JsonRPCErrorCode.ParseError,
        "Malformed JSON-RPC payload",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }
  if (typeof candidate !== "object" || candidate === null) {
    throw new RPCError(
      JsonRPCErrorCode.InvalidRequest,
      "JSON-RPC payload must be an object",
    );
  }
  const parsed = candidate as Partial<JsonRPCRequest>;
  if (parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string") {
    throw new RPCError(
      JsonRPCErrorCode.InvalidRequest,
      "Invalid JSON-RPC request",
    );
  }
  if (typeof parsed.id !== "number") {
    throw new RPCError(
      JsonRPCErrorCode.InvalidRequest,
      "JSON-RPC requests must include a numeric id",
    );
  }
  return {
    jsonrpc: "2.0",
    id: parsed.id,
    method: parsed.method,
    params: parsed.params === undefined ? {} : parsed.params,
  };
}
