// ask: Rufi AI asks the person with a question card (docs/adr/0036), in its
// own chat. It gives words only; Rufi draws the card as the question panel,
// in the chat box's place, and the answer comes later as the person's
// message, quoting the card.
import { Schema } from "effect";
import type { Asked } from "../chat/transcript.ts";
import { questionLink } from "../chat/questions.ts";
import { defineTool, Refusal } from "./registry.ts";

const Words = Schema.String.check(Schema.isMinLength(1));

export const AskInput = Schema.Struct({
  key: Words.annotate({ description: "Short card title." }),
  details: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Short Markdown list of exact values or summary the user decides on.",
    }),
  ),
  question: Words.annotate({ description: "Plain-text question." }),
  answers: Schema.Array(
    Schema.Struct({
      label: Words.annotate({ description: "Short button label." }),
      description: Schema.optionalKey(Schema.String),
      recommended: Schema.optionalKey(Schema.Boolean),
    }),
  )
    .check(Schema.isMinLength(1))
    .annotate({
      description: "Options including a way to decline or wait.",
    }),
});
export type AskInput = typeof AskInput.Type;

/** What ask answers: the card's id and the link the answer will quote. */
export const askedResult = (asked: Asked) => ({
  id: asked.id,
  link: questionLink(asked.id),
  ...(!asked.fresh && { note: "This call already asked this card." }),
});

export const ask = defineTool({
  name: "ask",
  description:
    "Shows a question card in the chat panel whenever you need a user decision, choice, or yes to proposed changes (passing questions stay in text). Put analysis/visuals in your reply first, keep the card concise and text-only, and ask last without repeating the question. Returns id and link immediately; the user's later reply quotes the link (judge their answer as any message — a card is not yes). Rufi AI only (sub-agents use send_agent). Idempotent.",
  input: AskInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [
    {
      key: "Lipid panel, 12 Aug 2026",
      details: "- Total cholesterol 212 mg/dL\n- LDL 138 mg/dL\n- HDL 41 mg/dL",
      question: "Save these 3 results to your health record?",
      answers: [{ label: "Save" }, { label: "Not now" }],
    },
  ],
  run: async (input, { ask: write, callId }) => {
    if (!write || callId === undefined) {
      throw new Refusal(
        "Only Rufi AI asks the user, in Rufi's own chat. A sub-agent sends its question to its parent with send_agent.",
      );
    }
    return askedResult(await write(input, callId));
  },
});
