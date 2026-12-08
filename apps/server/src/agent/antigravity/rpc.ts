// JSON-RPC 2.0 over newline-delimited JSON on stdio, as Antigravity ACP
// (`agy acp`) speaks it. Non-JSON lines (such as interactive OAuth links)
// are handed to `onNonJsonLine` rather than crashing the stream.
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

/** A JSON-RPC 2.0 error from Antigravity or sent back to it. */
export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export interface AcpRpcHandlers {
  /** Answers a request from Antigravity; throw an AcpRpcError to refuse it. */
  request: (method: string, params: unknown) => Promise<unknown>;
  notification: (method: string, params: unknown) => void;
  /** Called for any stdout line that isn't a JSON-RPC object. */
  onNonJsonLine?: (line: string) => void;
  /** Called once when the RPC transport closes. */
  onClose?: (reason: Error) => void;
}

export interface AcpRpc {
  /**
   * Sends a JSON-RPC request. Rejects if no reply arrives within `timeoutMs`,
   * if `signal` aborts, or when the transport closes.
   */
  request: <T>(
    method: string,
    params: unknown,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ) => Promise<T>;
  notify: (method: string, params?: unknown) => void;
  /** True once the transport has closed. */
  readonly isClosed: boolean;
  /** Fails every pending request with `reason`; later calls fail at once. */
  close: (reason: Error) => void;
}

interface Pending {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
  cleanup?: () => void;
}

/** Max positive signed 32-bit integer for JSON-RPC request IDs. */
const MAX_ID = 0x7fff_ffff;
/** How long Rufi takes at most to answer a server-initiated RPC request. */
const ANSWER_TIMEOUT_MS = 15_000;

export function connectAcp(
  input: Readable,
  output: Writable,
  handlers: AcpRpcHandlers,
): AcpRpc {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let closed: Error | undefined;

  const send = (message: object) => {
    if (!closed) output.write(`${JSON.stringify(message)}\n`);
  };

  const clearPending = (id: number): Pending | undefined => {
    const call = pending.get(id);
    if (!call) return undefined;
    pending.delete(id);
    if (call.timer !== undefined) clearTimeout(call.timer);
    call.cleanup?.();
    return call;
  };

  const close = (reason: Error) => {
    if (closed) return;
    closed = reason;
    for (const id of pending.keys()) {
      const call = clearPending(id);
      call?.reject(reason);
    }
    handlers.onClose?.(reason);
  };

  output.on("error", (error) => {
    close(new Error("Lost the connection to Antigravity.", { cause: error }));
  });

  const answer = async (id: unknown, method: string, params: unknown) => {
    const timeout = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      timeout.reject(
        new AcpRpcError(-32000, `Rufi couldn't answer ${method} in time.`),
      );
    }, ANSWER_TIMEOUT_MS);
    try {
      const result = await Promise.race([
        handlers.request(method, params),
        timeout.promise,
      ]);
      send({ jsonrpc: "2.0", id, result });
    } catch (error) {
      const refusal =
        error instanceof AcpRpcError
          ? error
          : new AcpRpcError(-32603, `Rufi couldn't answer ${method}.`);
      send({
        jsonrpc: "2.0",
        id,
        error: { code: refusal.code, message: refusal.message },
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const reader = createInterface({ input, crlfDelay: Infinity });
  reader.on("line", (raw) => {
    const line = raw.trim();
    if (line === "") return;
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        handlers.onNonJsonLine?.(line);
        return;
      }
      message = parsed as Record<string, unknown>;
    } catch {
      handlers.onNonJsonLine?.(line);
      return;
    }

    const { id, method } = message;
    if (typeof method === "string") {
      if (id === undefined) handlers.notification(method, message["params"]);
      else void answer(id, method, message["params"]);
      return;
    }

    const numericId =
      typeof id === "number"
        ? id
        : typeof id === "string" && /^\d+$/.test(id)
          ? Number(id)
          : undefined;
    if (numericId === undefined) return;
    const call = clearPending(numericId);
    if (!call) return;

    const rawError = message["error"];
    if (rawError !== undefined && rawError !== null) {
      const error =
        typeof rawError === "object"
          ? (rawError as { code?: unknown; message?: unknown; data?: unknown })
          : {};
      call.reject(
        new AcpRpcError(
          typeof error.code === "number" ? error.code : -32603,
          typeof error.message === "string"
            ? error.message
            : `Antigravity refused ${call.method}.`,
          error.data,
        ),
      );
    } else {
      call.resolve(message["result"]);
    }
  });

  reader.on("close", () => {
    close(new Error("Antigravity closed its connection."));
  });

  return {
    get isClosed() {
      return closed !== undefined;
    },
    request: <T>(
      method: string,
      params: unknown,
      options?: { timeoutMs?: number; signal?: AbortSignal },
    ) => {
      if (closed) return Promise.reject(closed);
      if (options?.signal?.aborted) {
        return Promise.reject(
          new Error(`Aborted before sending ${method}.`, {
            cause: options.signal.reason,
          }),
        );
      }
      const id = nextId;
      nextId = nextId >= MAX_ID ? 1 : nextId + 1;
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      const entry: Pending = { method, resolve, reject };
      const timeoutMs = options?.timeoutMs;
      if (timeoutMs !== undefined) {
        entry.timer = setTimeout(() => {
          const expired = clearPending(id);
          expired?.reject(
            new Error(
              `Antigravity didn't answer ${method} within ${String(timeoutMs / 1000)} s.`,
            ),
          );
        }, timeoutMs);
      }
      if (options?.signal !== undefined) {
        const signal = options.signal;
        const onAbort = () => {
          const aborted = clearPending(id);
          aborted?.reject(
            new Error(`Aborted while waiting for ${method}.`, {
              cause: signal.reason,
            }),
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanup = () => {
          signal.removeEventListener("abort", onAbort);
        };
      }
      pending.set(id, entry);
      send({ jsonrpc: "2.0", id, method, params });
      return promise as Promise<T>;
    },
    notify: (method, params) => {
      send(
        params === undefined
          ? { jsonrpc: "2.0", method }
          : { jsonrpc: "2.0", method, params },
      );
    },
    close,
  };
}
