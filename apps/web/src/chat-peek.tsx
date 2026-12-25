// Where Rufi peeks out in the chat, always behind something real: big behind
// the box of an empty chat, over the rim of its own question, and behind the
// box's right side while the AI works (scanning, or the face Rufi's AI chose
// in its reply) or tucked low while Rufi can't be reached. One at a time. It
// ducks when you scroll up to read, and while something else stands over the
// box; the chat keeps room for it under its last message, so it never covers
// your words. It reads nothing new and keeps nothing.
import type { ExpressionKey, PeekKey } from "@rufi/brand/mark";
import { Face, type Turn } from "@rufi/contracts";
import { Option, Schema } from "effect";
import { WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { useAgentsAtWork } from "./agents.tsx";
import { useConnection } from "./api.ts";
import { boxFor } from "./boxes.ts";
import type { Live } from "./live.ts";
import { useOpenCard } from "./question.tsx";
import { PeekingRufi } from "./rufi-mark.tsx";
import { workingOf } from "./transcript-state.ts";

/** Where Rufi is, with which face, and the room the chat keeps for it. */
interface Peeking {
  spot: "middle" | "question" | "side";
  face: ExpressionKey | PeekKey;
  /** Pixels under the last message, besides the chat's own space there. */
  room: number;
}

/** The show_face call's line in Activity (raw legacy slug or server label). */
const FACE_TOOLS = new Set(["rufi.show_face", "Showed expression"]);

const faceOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ face: Face })),
);

/** The face Rufi's AI showed last in the reply that runs, if it showed one. */
function chosenFace(state: Live): Face | undefined {
  const turn: Turn | undefined = Object.values(state.turns).find(
    (one) => one.status === "running",
  );
  if (turn === undefined) return undefined;
  for (const id of state.order.toReversed()) {
    const entry = state.entries[id];
    if (
      entry?.turnId === turn.id &&
      entry.activity === "tool" &&
      FACE_TOOLS.has(entry.text) &&
      entry.status === "done"
    ) {
      const shown = faceOf(entry.detail ?? "");
      if (Option.isSome(shown)) return shown.value.face;
    }
  }
  return undefined;
}

/** Where Rufi would peek in the person's chat now; null: nowhere. */
export function useChatPeek(
  live: StoreApi<Live>,
  personId: string,
): Peeking | null {
  const offline = useConnection() === "offline";
  const open = useStore(live, (state) => state.status === "open");
  const empty = useStore(live, (state) => state.order.length === 0);
  const sending = useStore(
    boxFor(personId).store,
    (state) => state.sending || state.accepted !== null,
  );
  const working = useStore(live, (state) => workingOf(state, sending) !== null);
  const chosen = useStore(live, chosenFace);
  const card = useOpenCard(live);
  if (offline) return { spot: "side", face: "tucked", room: 24 };
  if (!open) return null;
  if (card !== undefined) return { spot: "question", face: "asking", room: 84 };
  if (working) return { spot: "side", face: chosen ?? "scanning", room: 136 };
  return empty ? { spot: "middle", face: "greeting", room: 0 } : null;
}

/**
 * The box, or the question in its place, with Rufi behind it. `ducked`: you
 * read further up, or something else stands over the box.
 */
export function BehindBox({
  personId,
  peek,
  ducked,
  children,
}: {
  personId: string;
  peek: Peeking | null;
  ducked: boolean;
  children: ReactNode;
}) {
  const agents = useAgentsAtWork(personId).length > 0;
  const at = (spot: Peeking["spot"]) =>
    peek?.spot === spot && !ducked && !agents ? peek.face : undefined;
  return (
    <>
      {peek?.face === "tucked" && (
        <p
          role="status"
          className="flex items-center gap-1.5 px-3.5 pb-2 text-xs text-muted"
        >
          <WifiOff size={13} className="shrink-0" aria-hidden />
          Can't reach Rufi
        </p>
      )}
      <div className="relative">
        <PeekingRufi
          face={at("middle")}
          width={176}
          className="left-[67%] -translate-x-1/2"
        />
        <PeekingRufi
          face={at("question")}
          width={88}
          className="-left-[18px]"
        />
        <PeekingRufi face={at("side")} width={124} className="-right-[14px]" />
        <div className="relative">{children}</div>
      </div>
    </>
  );
}
