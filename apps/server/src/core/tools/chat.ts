// read_chat: earlier parts of the chat the AI is in, for when
// a new thread started with only the last messages, and a question card
// by its id, for an answer that quotes it.
import type { Chip, QuestionCard } from "@rufi/contracts";
import { Schema } from "effect";
import { cardForAi, quoted } from "../chat/questions.ts";
import { senderOf, withQuestions } from "../chat/transcript.ts";
import { defineTool, Refusal } from "./registry.ts";

/** Entries in one page at most; the description says the same number. */
const PAGE_MAX = 50;

const Input = Schema.Struct({
  before: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description: "`next_before` position to page older entries.",
    }),
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: PAGE_MAX }),
    ).annotate({ description: `1–${String(PAGE_MAX)} (default 20).` }),
  ),
  question: Schema.optionalKey(
    Schema.String.annotate({
      description: "Question card id from rufi:/chat/questions/<id>.",
    }),
  ),
});

/** An agent's message's agent, its name then and why it came. */
function agentOf(details: string | null) {
  const { agent, from } = senderOf(details);
  return agent === undefined || from === undefined
    ? {}
    : { agent, title: from.title, about: from.about };
}

export const readChat = defineTool({
  name: "read_chat",
  description: `Earlier entries of this chat, newest first (max ${String(PAGE_MAX)}/page; paginate via \`next_before\` → \`before\`). Kinds: \`message\`, \`steer\`, \`reply\`, \`activity\`, \`receipt\`, \`event\` (Rufi system note, not user words), \`brief\`, \`agent\` (sub-agent message, not user words), \`question\`. Pass \`question\` id from \`rufi:/chat/questions/<id>\` to fetch one card. Rufi chooses the chat.`,
  input: Input,
  callers: "model",
  readOnly: true,
  destructive: false,
  activitySummary: true,
  examples: [
    {},
    { before: 41, limit: 20 },
    { question: "019a6c2e-5b1f-7c3d-8e4a-2f6b9d1c7e05" },
  ],
  run: async (input, { store, personId, chatId }) => {
    if (!store || personId === undefined || chatId === undefined) {
      throw new Refusal(
        "This isn't Rufi's chat, so it has nothing earlier to read.",
      );
    }
    const limit = input.limit ?? 20;
    let query = store.query
      .selectFrom("transcript_entries")
      .select([
        "id",
        "seq",
        "kind",
        "text",
        "activity",
        "detail",
        "status",
        "details",
        "questions",
        "refs",
        "card",
        "answer",
        "created_at",
      ])
      .where("person_id", "=", personId)
      .where("chat_id", "=", chatId)
      // The AI's reasoning is kept for people to trace, not read back.
      .where("kind", "!=", "reasoning");
    if (input.question !== undefined) {
      query = query
        .where("id", "=", input.question)
        .where("kind", "=", "question");
    }
    if (input.before !== undefined)
      query = query.where("seq", "<", input.before);
    const rows = await query
      .orderBy("seq", "desc")
      .limit(limit + 1)
      .execute();
    if (input.question !== undefined && rows.length === 0) {
      throw new Refusal("This chat has no question card with that id.");
    }
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      entries: page.map((row) => ({
        position: row.seq,
        kind: row.kind,
        ...(row.kind === "question" && { id: row.id }),
        text:
          row.card !== null
            ? cardForAi(
                row.id,
                JSON.parse(row.card) as QuestionCard,
                row.answer === null
                  ? undefined
                  : (JSON.parse(row.answer) as {
                      message: string;
                      index: number;
                    }),
              )
            : row.refs !== null
              ? quoted(row.text, JSON.parse(row.refs) as Chip[])
              : // A reply with the questions it asked, as the chat shows it.
                withQuestions(row.text, row.questions),
        ...(row.detail !== null && { detail: row.detail }),
        ...(row.status !== null &&
          row.status !== "done" && { status: row.status }),
        ...(row.kind === "agent" && agentOf(row.details)),
        at: row.created_at,
      })),
      ...(rows.length > limit && last && { next_before: last.seq }),
    };
  },
});
