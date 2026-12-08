// A local stand-in for the model endpoint, so the real Codex binary runs real
// turns offline. No sign-in and no AI: Codex reaches it through a provider of
// the test's own (codexArgs).
// With a `script`, it answers each request with the script's next step (an
// exec call or text), reporting the step's tokens as the usage so a test can
// force compaction. Codex's own compaction request is always answered with a
// summary and takes no step. Without a `script`, "command" runs a long command
// that ignores TERM and leaves a background child, and anything else answers
// "ok:<text>".
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface ModelRequest {
  model?: string;
  input: {
    type?: string;
    role?: string;
    content?: { type?: string; text?: string; image_url?: string }[];
    output?: string | { type?: string; text?: string; image_url?: string }[];
    tools?: unknown[];
  }[];
  tools?: unknown[];
  reasoning?: { effort?: string };
}

/** One scripted answer: JavaScript for Codex's `exec` tool, or text. */
export type Step = ({ exec: string } | { text: string }) & {
  /** The usage the answer reports; over Codex's limit, it compacts. */
  tokens?: number;
};

export interface FakeModel {
  /** The base URL for Codex's provider setting. */
  url: string;
  /** Every request body Codex sent, in order. */
  requests: ModelRequest[];
  /** The steps still to come; a test can add more. */
  script: Step[];
  close: () => Promise<void>;
}

/** The progress note "note first" writes before its calls. */
export const NOTE = "Checking your record first.";

/**
 * Codex's arguments to run on a provider of the test's own at `url`, which
 * needs no sign-in. Rufi itself runs Codex on its default provider.
 */
export const codexArgs = (url = "http://127.0.0.1:9/v1") => [
  "-c",
  'model_provider="rufi_test"',
  "-c",
  `model_providers.rufi_test={ name = "Rufi test", base_url = "${url}", wire_api = "responses" }`,
];

/** The prompt Codex sends to have the thread summarised (0.159.3). */
const COMPACTION = "You are performing a CONTEXT CHECKPOINT COMPACTION";

export async function fakeModel(
  options: {
    script?: readonly Step[];
  } = {},
): Promise<FakeModel> {
  const script = [...(options.script ?? [])];
  const requests: FakeModel["requests"] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (!request.url?.endsWith("/responses")) {
        response.writeHead(404);
        response.end();
        return;
      }
      const body = JSON.parse(
        Buffer.concat(chunks).toString("utf8"),
      ) as FakeModel["requests"][number];
      requests.push(body);
      const texts = body.input
        .filter((item) => item.role === "user")
        .flatMap((item) => (item.content ?? []).map((part) => part.text ?? ""));
      const last = texts.at(-1) ?? "";
      response.writeHead(200, { "content-type": "text/event-stream" });
      const event = (data: { type: string }) => {
        response.write(
          `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`,
        );
      };
      const id = `resp-${String(requests.length)}`;
      event({ type: "response.created", response: { id } } as { type: string });
      const completed = (tokens = 2) => {
        event({
          type: "response.completed",
          response: {
            id,
            usage: {
              input_tokens: tokens - 1,
              input_tokens_details: null,
              output_tokens: 1,
              output_tokens_details: null,
              total_tokens: tokens,
            },
          },
        } as { type: string });
        response.end();
      };
      const emitItem = (item: object) => {
        for (const type of [
          "response.output_item.added",
          "response.output_item.done",
        ]) {
          event({ type, item } as { type: string });
        }
      };
      const say = (text: string, tokens?: number) => {
        emitItem({
          type: "message",
          role: "assistant",
          id: `msg-${String(requests.length)}`,
          content: [{ type: "output_text", text }],
        });
        completed(tokens);
      };
      if (options.script) {
        if (last.startsWith(COMPACTION)) {
          say("Summary: the reading so far.");
          return;
        }
        const step = script.shift() ?? { text: "done" };
        if ("text" in step) {
          say(step.text, step.tokens);
          return;
        }
        emitItem({
          type: "custom_tool_call",
          id: `ctc-${String(requests.length)}`,
          call_id: `call-${String(requests.length)}`,
          name: "exec",
          input: step.exec,
        });
        completed(step.tokens);
        return;
      }
      const ran = body.input.some(
        (item) => item.type === "function_call_output",
      );
      if (last.includes("command") && !ran) {
        emitItem({
          type: "function_call",
          call_id: "call-command",
          name: "exec_command",
          arguments: JSON.stringify({
            cmd: 'trap "" TERM; sleep 300 & sleep 301',
            yield_time_ms: 60_000,
          }),
        });
        completed();
        return;
      }
      say(`ok:${last}`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/v1`,
    requests,
    script,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
