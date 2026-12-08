import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineTool, NoInput, toolCaller } from "../core/tools/registry.ts";
import { diagnostics, errorCode, type LogEvent, noEffectLogs } from "./logs.ts";

const HEALTH_TEXT = "Asha Fictional HbA1c 7.9% on metformin";
const FAKE_TOKEN = ["fictional", "token", "0123456789".repeat(6)].join(".");

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-logs-"));
});

const lines = async (path: string) =>
  (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((line) => {
      const { time, ...event } = JSON.parse(line) as Record<string, unknown>;
      expect(Number.isNaN(Date.parse(String(time)))).toBe(false);
      return event;
    });

describe("the log file", () => {
  it("never gets health text or tokens in a failing tool's error and uses 0600/0700 permissions", async () => {
    const { log, path } = diagnostics(home);
    const leaky = defineTool({
      name: "leaky",
      description: "Fails with private details in its error.",
      input: NoInput,
      callers: "model",
      readOnly: true,
      destructive: false,
      examples: [{}],
      run: () => {
        throw new Error(`${HEALTH_TEXT} ${FAKE_TOKEN}`);
      },
    });
    await toolCaller(
      [leaky],
      () => ({ store: undefined, personId: undefined }),
      log,
    )("leaky", {});
    const text = await readFile(path, "utf8");
    expect(text).not.toContain("HbA1c");
    expect(text).not.toContain(FAKE_TOKEN.slice(0, 20));
    expect(await lines(path)).toEqual([
      { event: "tool.failed", tool: "leaky", error: "Error" },
    ]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(home, "logs"))).mode & 0o777).toBe(0o700);
  });

  it("keeps only known fields and valid shapes, blocking __proto__, constructor, and unknown events", async () => {
    const { log, path } = diagnostics(home);
    log("codex.request", {
      method: "item/tool/call",
      status: "completed",
      error: "ENOENT",
      ms: 41,
    });
    log("codex.request", {
      method: "HbA1c:7.9",
      tool: HEALTH_TEXT,
      what: "metformin",
      status: HEALTH_TEXT,
      error: "rt-fictional-short",
      code: FAKE_TOKEN,
      ms: Number.NaN,
      note: "fictional",
      [HEALTH_TEXT]: 1,
      constructor: "HbA1c:7.9",
      toString: "rt-fictional-short",
    });
    const parsed = JSON.parse('{"__proto__": "metformin"}') as Record<
      string,
      string
    >;
    log("codex.request", parsed);
    log(HEALTH_TEXT as LogEvent);
    expect(await lines(path)).toEqual([
      {
        event: "codex.request",
        method: "item/tool/call",
        status: "completed",
        error: "ENOENT",
        ms: 41,
      },
      {
        event: "codex.request",
        method: "other",
        tool: "other",
        what: "other",
        status: "other",
        error: "other",
        code: "other",
        ms: "other",
      },
      { event: "codex.request" },
      { event: "unnamed" },
    ]);
  });

  it("gives an error's code or kind, never its message", () => {
    const busy = Object.assign(new Error(HEALTH_TEXT), { code: "ELOCKED" });
    expect(errorCode(busy)).toBe("ELOCKED");
    expect(errorCode(Object.assign(new Error(), { code: -32601 }))).toBe(
      "-32601",
    );
    expect(errorCode(new TypeError(HEALTH_TEXT))).toBe("TypeError");
    expect(
      errorCode(Object.assign(new Error(), { code: "rt-fictional-short" })),
    ).toBe("Error");
    expect(
      errorCode(Object.assign(new Error(), { name: "Metformin" })),
    ).toBe("other");
    expect(errorCode(HEALTH_TEXT)).toBe("other");
  });

  it("silences Effect logs completely", async () => {
    const write = vi.spyOn(process.stdout, "write");
    const writeErr = vi.spyOn(process.stderr, "write");
    const consoleCalls = (
      ["log", "info", "warn", "error", "debug"] as const
    ).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    try {
      await Effect.runPromise(
        Effect.logError(HEALTH_TEXT, { token: "rt-fictional-short" }).pipe(
          Effect.withLogSpan("diabetes"),
          Effect.provide(noEffectLogs),
        ),
      );
      for (const spy of [write, writeErr, ...consoleCalls]) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
});
