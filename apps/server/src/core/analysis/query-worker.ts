// Worker entry point for query_health_data: runs person-scoped SQLite reads,
// in-memory database construction, and arbitrary read-only SQL off the server's
// main event loop so the parent can enforce an independent wall-clock deadline,
// abort signal, and V8 memory ceiling via worker.terminate().
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import {
  AnalysisPersonNotFound,
  AnalysisQueryError,
  inspectPersonAnalysis,
  queryPersonAnalysis,
  type AnalysisFormat,
} from "./query.ts";

export interface AnalysisWorkerRequest {
  readonly dbPath?: string;
  readonly serializedDb?: Uint8Array;
  readonly personId: string;
  readonly includeRemoved: boolean;
  readonly sql?: string;
  readonly format?: AnalysisFormat;
  readonly maxRows?: number;
  readonly maxBytes?: number;
}

export type AnalysisWorkerResponse =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly kind: "not_found" | "query_error" | "unexpected";
      readonly message: string;
    };

const port = parentPort;
if (port) {
  const req = workerData as AnalysisWorkerRequest;
  let sourceDb: DatabaseSync | undefined;
  try {
    if (req.dbPath !== undefined) {
      sourceDb = new DatabaseSync(req.dbPath, {
        readOnly: true,
        allowExtension: false,
      });
    } else if (req.serializedDb !== undefined) {
      sourceDb = new DatabaseSync(":memory:", { allowExtension: false });
      sourceDb.deserialize(req.serializedDb);
    } else {
      throw new AnalysisQueryError("No source database was provided.");
    }
    sourceDb.exec("PRAGMA temp_store = MEMORY;");
    sourceDb.exec("PRAGMA query_only = ON;");
    sourceDb.exec("PRAGMA busy_timeout = 2000;");

    const result =
      req.sql === undefined
        ? inspectPersonAnalysis(sourceDb, req.personId, {
            includeRemoved: req.includeRemoved,
          })
        : queryPersonAnalysis(sourceDb, req.personId, req.sql, {
            includeRemoved: req.includeRemoved,
            ...(req.format !== undefined && { format: req.format }),
            ...(req.maxRows !== undefined && { maxRows: req.maxRows }),
            ...(req.maxBytes !== undefined && { maxBytes: req.maxBytes }),
          });

    const response: AnalysisWorkerResponse = { ok: true, result };
    port.postMessage(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind =
      error instanceof AnalysisPersonNotFound
        ? "not_found"
        : error instanceof AnalysisQueryError
          ? "query_error"
          : "unexpected";
    const response: AnalysisWorkerResponse = { ok: false, kind, message };
    port.postMessage(response);
  } finally {
    sourceDb?.close();
  }
}
