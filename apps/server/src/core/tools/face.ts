// show_face: the AI shows a face on Rufi, the dog in the sidebar, for a
// moment of the conversation. It writes nothing; the screens see the call in
// the reply's Activity.
import { Face } from "@rufi/contracts";
import { Schema } from "effect";
import { defineTool } from "./registry.ts";

export const showFace = defineTool({
  name: "show_face",
  description:
    "Optionally shows an expression on Rufi in the sidebar until your next reply: question, found, tip, playful, alert (last call wins). For conversational tone only — never react to a health value or result.",
  input: Schema.Struct({ face: Face }),
  callers: "model",
  readOnly: true,
  destructive: false,
  examples: [{ face: "question" }],
  run: () => undefined,
});
