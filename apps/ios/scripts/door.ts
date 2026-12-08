// Rufi's door for the iPhone app in the Simulator, on this Mac only, with
// fictional data. It is the screens' test setup (apps/web/e2e/rufi.ts): a
// fresh folder with the fictional family, and a scripted Rufi AI whose
// every reply thinks, then answers REPLY, with a visual; the chat has an
// open question card (ADR 0036). A message with
// "hang" in it keeps its reply running until Stop (what is sent meanwhile
// waits); "Read my report" starts an agent, Reader, that works until
// stopped; "Ask a checker" starts one, Checker, that answers. Each has
// its own call id, as Codex's are, since an agent's id is made from it.
// Tailscale is never run: a stand-in serves HTTPS at this Mac's network
// address on the door's port, with a certificate from a
// certificate authority made here, and passes it on to the door on
// 127.0.0.1, as Tailscale Serve does. The Simulator trusts that authority
// once it is added to it (xcrun simctl keychain <device> add-root-cert).
//
//   node apps/ios/scripts/door.ts <folder>
//
// <folder> keeps the authority between runs (ca.pem, to add to the
// Simulator) and each run's data folder. It prints Rufi's link for this
// Mac's browser, and a new one at each `kill -USR1 <its pid>`: Settings ›
// iPhone › Pair an iPhone makes the pairing link. Ctrl-C stops it. It proves the app against the door's real code; it can't
// prove Tailscale on the Mac or the iPhone, or a tailnet certificate.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import {
  request as plainRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer, request, type Server } from "node:https";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Rufi } from "../../web/e2e/rufi.ts";
import type { Reach } from "../../server/src/server/remote.ts";
import type { Tailscale } from "../../server/src/server/tailscale.ts";

/** A visual of the family's HbA1c, as Rufi AI draws one (ADR 0034). */
const VISUAL = [
  "<style>.r{font-family:var(--font-ui);color:var(--ink)}.row{display:flex;align-items:center;gap:8px;margin:6px 0}",
  ".d{width:5.5em;color:var(--muted)}.bar{height:12px;border-radius:6px;background:var(--accent)}</style>",
  '<div class="r"><div class="row"><span class="d">Feb 2026</span><div class="bar" style="width:74%"></div><span>7.4 %</span></div>',
  '<div class="row"><span class="d">May 2026</span><div class="bar" style="width:71%"></div><span>7.1 %</span></div>',
  '<div class="row"><span class="d">Aug 2026</span><div class="bar" style="width:68%"></div><span>6.8 %</span></div></div>',
].join("\n");

/**
 * What Rufi AI answers every message, after a thought: a result of the
 * family's, drawn, and linked.
 */
const REPLY = [
  "Your **HbA1c** was 6.8 % on 12 Aug 2026, above the 4.0–5.6 range.",
  "",
  "```rufi-visual",
  VISUAL,
  "```",
  "",
  "[See your HbA1c results](rufi:/tests/tst-hba1c) · [What HbA1c measures](https://example.com/hba1c)",
].join("\n");
const THOUGHT = "**Reading the record**\n\nAsha's HbA1c results, newest first.";

const run = promisify(execFile);
const folder = process.argv[2];
if (folder === undefined) {
  throw new Error("Usage: node apps/ios/scripts/door.ts <folder>");
}
await mkdir(folder, { recursive: true, mode: 0o700 });

/** This Mac's IPv4 address on its network, which the Simulator reaches. */
const address = Object.values(networkInterfaces())
  .flat()
  .find((one) => one?.family === "IPv4" && !one.internal)?.address;
if (address === undefined) throw new Error("This Mac has no network address.");

// The authority, kept; the certificate for this address, made each run.
const ca = join(folder, "ca.pem");
const caKey = join(folder, "ca-key.pem");
if (!existsSync(ca)) {
  await run("openssl", [
    "req",
    "-x509",
    "-sha256",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "365",
    "-subj",
    "/CN=Rufi local door (fictional data only)",
    "-keyout",
    caKey,
    "-out",
    ca,
  ]);
}
const key = join(folder, "door-key.pem");
const csr = join(folder, "door.csr");
const cert = join(folder, "door.pem");
const extensions = join(folder, "door.ext");
await run("sh", [
  "-c",
  `printf 'subjectAltName=IP:${address}\\nextendedKeyUsage=serverAuth\\nbasicConstraints=CA:FALSE\\n' > '${extensions}'`,
]);
await run("openssl", [
  "req",
  "-newkey",
  "rsa:2048",
  "-nodes",
  "-subj",
  `/CN=${address}`,
  "-keyout",
  key,
  "-out",
  csr,
]);
await run("openssl", [
  "x509",
  "-req",
  "-sha256",
  "-in",
  csr,
  "-CA",
  ca,
  "-CAkey",
  caKey,
  "-CAcreateserial",
  "-CAserial",
  join(folder, "ca.srl"),
  "-days",
  "30",
  "-extfile",
  extensions,
  "-out",
  cert,
]);
const tls = {
  key: await readFile(key),
  cert: await readFile(cert),
  ca: await readFile(ca),
};

/** Passes one request on to the door on 127.0.0.1, streams included. */
function pass(port: number, incoming: IncomingMessage, out: ServerResponse) {
  const sent = plainRequest(
    {
      host: "127.0.0.1",
      port,
      method: incoming.method,
      path: incoming.url,
      headers: {
        ...incoming.headers,
        "x-forwarded-for": incoming.socket.remoteAddress ?? "",
      },
    },
    (answer) => {
      out.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(out);
    },
  );
  sent.on("error", () => out.destroy());
  out.on("close", () => sent.destroy());
  incoming.pipe(sent);
}

/** The stand-in's HTTPS listeners: each public port, and the door's port it passes to. */
const served = new Map<number, { server: Server; door: number }>();
/** Listens with HTTPS on `at`, passing each request to the door on `door`. */
const listen = async (at: number, door: number) => {
  if (served.has(at)) return;
  const server = createServer(tls, (incoming, out) => {
    pass(door, incoming, out);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(at, address, resolve);
  });
  served.set(at, { server, door });
};
const unlisten = async (at: number) => {
  const found = served.get(at);
  served.delete(at);
  if (found) await new Promise((closed) => found.server.close(closed));
};
const tailscale: Tailscale = {
  name: () => Promise.resolve(address),
  serve: (port) => listen(port, port),
  off: unlisten,
  // Funnel's public port, as Tailscale would say it serves it.
  served: () =>
    Promise.resolve({
      Web: Object.fromEntries(
        [...served].map(([at, { door }]) => [
          `${address}:${String(at)}`,
          { Handlers: { "/": { Proxy: `http://127.0.0.1:${String(door)}` } } },
        ]),
      ),
      AllowFunnel: Object.fromEntries(
        [...served.keys()].map((at) => [`${address}:${String(at)}`, true]),
      ),
    }),
  funnel: listen,
  funnelOff: unlisten,
};

/** The door's check, through the stand-in's HTTPS, trusting its authority. */
const reach: Reach = (url, init) => {
  const { hostname, port, pathname } = new URL(url);
  return new Promise<Response>((resolve, reject) => {
    const sent = request(
      {
        host: hostname,
        port: Number(port),
        method: init.method ?? "GET",
        path: pathname,
        ca: tls.ca,
        headers: { "content-type": "application/json" },
      },
      (answer) => {
        let text = "";
        answer.setEncoding("utf8");
        answer.on("data", (chunk: string) => (text += chunk));
        answer.on("end", () => {
          resolve(new Response(text, { status: answer.statusCode }));
        });
      },
    );
    sent.on("error", reject);
    sent.end(typeof init.body === "string" ? init.body : "");
  });
};

const rufi = new Rufi(await mkdtemp(join(folder, "data-")));
/**
 * A question card still open after the fixture's answered one (ADR 0036),
 * to tap in the Simulator.
 */
const OPEN_CARD = `
  INSERT INTO transcript_entries (id, person_id, chat_id, seq, turn_id, kind, text, card, revision, created_at, updated_at) VALUES
    ('ent-a7', 'asha', 'c-asha', 7, NULL, 'question', '**Lipid panel, 12 Aug 2026**

- LDL 138 mg/dL
- HDL 41 mg/dL

Save these 2 results to your health record?

- Save
- Not now', '{"kind":"choice","key":"Lipid panel, 12 Aug 2026","details":"- LDL 138 mg/dL\\n- HDL 41 mg/dL","question":"Save these 2 results to your health record?","answers":[{"label":"Save","description":"Adds both to your health record","recommended":true},{"label":"Not now"}]}', 7, '2026-10-05T08:01:00Z', '2026-10-05T08:01:00Z');
  UPDATE chats SET revision = 7 WHERE id = 'c-asha';`;

// The family, with a row of each kind the iPhone's own pages show.
await rufi.family(
  await readFile(
    join(import.meta.dirname, "../../server/tests/fixtures/record-pages.sql"),
    "utf8",
  ),
  OPEN_CARD,
);
/** Each step of the stand-in, and what failed, in this script's output. */
const said = Object.fromEntries(
  Object.entries(tailscale).map(([step, does]) => [
    step,
    async (...args: never[]) => {
      try {
        return await (does as (...a: never[]) => Promise<unknown>)(...args);
      } catch (error) {
        console.error(`tailscale ${step} failed:`, error);
        throw error;
      }
    },
  ]),
) as unknown as Tailscale;
await rufi.start({
  scenario: {
    answer: REPLY,
    reasoning: [THOUGHT],
    callsByText: {
      "Read my report": [
        {
          id: "call-reader",
          tool: "start_agent",
          arguments: { title: "Reader", task: "reader: hang on page 1" },
        },
      ],
      "Ask a checker": [
        {
          id: "call-checker",
          tool: "start_agent",
          arguments: { title: "Checker", task: "checker: compare the reports" },
        },
      ],
    },
  },
  tailscale: said,
  reach,
});
console.log(`The Simulator trusts ${ca} once added to it.`);
console.log("Rufi on this Mac (its link works once):");
console.log(rufi.link());
process.on("SIGUSR1", () => {
  console.log(rufi.link());
});
process.on("SIGINT", () => {
  void Promise.all([...served.keys()].map((port) => tailscale.off(port)))
    .then(() => rufi.close())
    .finally(() => process.exit(0));
});
