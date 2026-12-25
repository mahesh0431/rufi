// The iPhone app's fixtures: what the record's routes answer for a
// fictional record, and the door's two pages a visual draws in, with their
// headers, kept in apps/ios/RufiTests/Fixtures, which the app's tests
// decode. A route that answers differently fails here until the files
// are written again (`pnpm ios:fixtures`), so a change to what the screens
// read can't leave the iPhone behind unseen.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Scope } from "effect";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codexAdapter } from "../agent/codex/adapter.ts";
import { databasePath, openWritable } from "../core/store/database.ts";
import { FAMILY } from "../../tests/fixtures/golden.ts";
import { PROOF_HEADER } from "./api.ts";
import { agentSetup, startCore, type Core } from "./core.ts";
import type { App } from "./http.ts";
import { visualCardRoute, visualFrameRoute } from "./visual-frame.ts";

const FAKE = join(import.meta.dirname, "../../tests/fake-codex.ts");
const MORE = join(import.meta.dirname, "../../tests/fixtures/record-pages.sql");
const FIXTURES = join(import.meta.dirname, "../../../ios/RufiTests/Fixtures");
const WRITE = process.env["WRITE_IOS_FIXTURES"] === "1";
// One Mac's clock wherever this runs: Today's day, zone and doses are its.
process.env["TZ"] = "Europe/Berlin";
const NOW = "2026-10-06T06:30:00.000Z";

/** Each fixture: its file's name and the route that answers it. */
const ROUTES: readonly (readonly [string, string])[] = [
  ["overview", "/api/people/asha/overview"],
  ["home-layout", "/api/people/asha/home-layout"],
  ["record-condition", "/api/people/asha/record/condition"],
  ["record-allergy", "/api/people/asha/record/allergy"],
  ["record-symptom", "/api/people/asha/record/symptom"],
  ["record-care_event", "/api/people/asha/record/care_event"],
  ["detail-condition", "/api/people/asha/record/condition/cond-a1"],
  ["detail-none_known", "/api/people/asha/record/none_known/nk-a1"],
  ["detail-result-amended", "/api/people/asha/record/result/res-a4"],
  ["detail-result-current", "/api/people/asha/record/result/res-a5"],
  ["follow-ups", "/api/people/asha/follow-ups"],
  ["lab-results", "/api/people/asha/lab-results"],
  ["vitals", "/api/people/asha/vitals"],
  ["threads", "/api/people/asha/threads"],
  ["thread-diabetes", "/api/people/asha/threads/thr-a1"],
  ["test-tsh", "/api/people/asha/tests/tst-tsh"],
  ["detail-test-tsh", "/api/people/asha/record/test/tst-tsh"],
  ["record-measurement", "/api/people/asha/record/measurement"],
  ["record-medicine_use", "/api/people/asha/record/medicine_use"],
  ["detail-medicine", "/api/people/asha/record/medicine_use/med-a1"],
  ["today", "/api/people/asha/today"],
  [
    "doses",
    "/api/people/asha/doses?from=2026-10-01&to=2026-10-14&medicine=med-a1",
  ],
  ["documents", "/api/people/asha/documents"],
  ["document-items", "/api/people/asha/documents/doc-asha-aug/items"],
  ["document-reading", "/api/people/asha/documents/doc-asha-aug/reading"],
  ["document-delete", "/api/people/asha/documents/doc-asha-aug/delete"],
  ["record-visit", "/api/people/asha/record/visit"],
  ["detail-visit", "/api/people/asha/record/visit/vis-a1"],
  ["chat", "/api/people/asha/chat"],
  ["chat-draft", "/api/people/asha/chat/draft"],
  ["chat-queue", "/api/people/asha/chat/queue"],
  ["briefs", "/api/people/asha/briefs"],
  ["brief", "/api/people/asha/briefs/brief-a1"],
];

let home: string;
let scope: Scope.Closeable | undefined;
let core: Core;
let headers: Record<string, string>;

function call(
  method: string,
  path: string,
  extra: Record<string, string>,
  body?: unknown,
): Promise<{
  status: number;
  text: string;
  cookie: string;
  headers: import("node:http").IncomingHttpHeaders;
}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: core.port,
        method,
        path,
        headers: { host: `127.0.0.1:${String(core.port)}`, ...extra },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            text,
            headers: res.headers,
            cookie: (res.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "",
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) {
      req.setHeader("content-type", "application/json");
      req.end(JSON.stringify(body));
    } else req.end();
  });
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-ios-fixtures-"));
  const store = openWritable(databasePath(home));
  try {
    store.db.exec(await readFile(FAMILY, "utf8"));
    store.db.exec(await readFile(MORE, "utf8"));
  } finally {
    store.close();
  }
  const opened = await Effect.runPromise(Scope.make());
  scope = opened;
  core = await Effect.runPromise(
    startCore({
      home,
      adapters: [
        codexAdapter({
          home,
          ...agentSetup(home),
          command: { file: process.execPath, args: [FAKE] },
          env: { PATH: process.env["PATH"] ?? "", FAKE_CODEX: "{}" },
          version: "0.0.0",
        }),
      ],
      log: () => undefined,
      now: () => NOW,
    }).pipe(Scope.provide(opened)),
  );
  const launch =
    new URLSearchParams(new URL(core.launchUrl()).hash.slice(1)).get(
      "launch",
    ) ?? "";
  const origin = `http://127.0.0.1:${String(core.port)}`;
  const session = await call("POST", "/api/session", { origin }, { launch });
  const { proof } = JSON.parse(session.text) as { proof: string };
  headers = { origin, cookie: session.cookie, [PROOF_HEADER]: proof };
});

afterAll(async () => {
  if (scope) await Effect.runPromise(Scope.close(scope, Exit.void));
});

it("expands the catalog and briefs only for the requested person and validates the exact response", async () => {
  const base = "/api/people/asha";
  const labs = base + "/lab-results?include=values";
  const answer = await call("GET", labs, headers);
  const { pages, ...catalog } = JSON.parse(answer.text) as {
    pages: { test: { id: string } }[];
  };
  expect(catalog).toEqual(
    JSON.parse((await call("GET", base + "/lab-results", headers)).text),
  );
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.find((p) => p.test.id === "tst-tsh")).toEqual(
    JSON.parse((await call("GET", base + "/tests/tst-tsh", headers)).text),
  );
  const tag = answer.headers.etag ?? "";
  expect(tag).toMatch(/^W\//);
  const same = await call("GET", labs, {
    ...headers,
    "if-none-match": tag,
    "accept-encoding": "gzip",
  });
  expect(same.status).toBe(304);
  expect(same.text).toBe("");
  expect(same.headers).toMatchObject({
    etag: tag,
    "cache-control": "no-store",
    vary: "Accept-Encoding",
    "x-content-type-options": "nosniff",
  });
  for (const path of ["lab-results?include=values", "briefs?include=body"]) {
    expect(
      (
        await call("GET", "/api/people/nobody/" + path, {
          ...headers,
          "if-none-match": "*",
        })
      ).status,
    ).toBe(404);
    expect((await call("GET", base + "/" + path + "x", headers)).status).toBe(
      400,
    );
  }
  expect(
    (await call("GET", base + "/today", headers)).headers.etag,
  ).toBeUndefined();
  const brief = JSON.parse(
    (await call("GET", base + "/briefs/brief-a1", headers)).text,
  ) as { brief: { origin: string; markdown: string } };
  const expanded = JSON.parse(
    (await call("GET", base + "/briefs?include=body", headers)).text,
  ) as { briefs: unknown[] };
  expect(expanded.briefs[0]).toMatchObject({
    markdown: brief.brief.markdown,
    origin: brief.brief.origin,
    changedSince: true,
    charts: [],
  });
  expect(expanded.briefs[0]).not.toHaveProperty("sources");
});

describe("the iPhone's fixtures", () => {
  it.each(ROUTES)("%s is what its route answers", async (name, path) => {
    const answer = await call("GET", path, headers);
    expect(answer.status).toBe(200);
    const file = join(FIXTURES, `${name}.json`);
    if (WRITE) await writeFile(file, answer.text);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(
      JSON.parse(answer.text),
    );
  });
});

describe("the iPhone's fixture of the visual's pages", () => {
  it("is what the door serves: each page with its headers", async () => {
    const door: App = new Hono();
    // A stand-in for the visual's own script (built with the screens):
    // the iPhone's test sees it ran under the kept policy.
    visualFrameRoute(door, "document.documentElement.dataset.kit = 'ran';");
    visualCardRoute(door);
    const pages: Record<string, unknown> = {};
    for (const path of ["/visual-card.html", "/visual-frame.html"]) {
      const answer = await door.request(path);
      expect(answer.status).toBe(200);
      const body = await answer.text();
      // The iPhone replays the saved document under its original script policy.
      if (path === "/visual-frame.html") {
        const card = /^\s*const card = (.+);$/m.exec(body)?.[1];
        const script = JSON.parse(card ?? "null") as string;
        const digest = createHash("sha256").update(script).digest("base64");
        expect(answer.headers.get("content-security-policy")).toContain(
          `'sha256-${digest}'`,
        );
      }
      pages[path] = {
        headers: Object.fromEntries(answer.headers),
        body,
      };
    }
    const file = join(FIXTURES, "visual-pages.json");
    if (WRITE) await writeFile(file, JSON.stringify(pages));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(pages);
  });
});
