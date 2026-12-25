// Rufi's mark at the top of the sidebar: its face says what Rufi is doing
// (mood.ts), from what the frame already reads: the connection, the
// sign-in, the person's chat as its live stream holds it (with the face
// Rufi's AI chose in its reply) and the readings. It reads nothing new and
// keeps nothing.
import { Face, type Person, type Turn } from "@rufi/contracts";
import { Option, Schema } from "effect";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useConnection } from "./api.ts";
import { liveStore, type Live } from "./live.ts";
import { moodOf } from "./mood.ts";
import { useStatus } from "./reads.ts";
import { RufiMark } from "./rufi-mark.tsx";
import { isRunning } from "./transcript-state.ts";

/** How long the mark shows a job just finished. */
const DONE_MS = 3_000;

/** The show_face call's line in Activity (raw legacy slug or server label). */
const FACE_TOOLS = new Set(["rufi.show_face", "Showed expression"]);

const faceOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ face: Face })),
);

/** The reply that started last, if any. */
const lastTurn = (state: Live): Turn | undefined =>
  Object.values(state.turns).reduce<Turn | undefined>(
    (last, turn) =>
      last === undefined || turn.startedAt > last.startedAt ? turn : last,
    undefined,
  );

/** The face Rufi's AI showed last in its latest reply, if it showed one. */
function chosenFace(state: Live): Face | undefined {
  const turn = lastTurn(state);
  if (turn === undefined) return undefined;
  for (let i = state.order.length - 1; i >= 0; i -= 1) {
    const entry = state.entries[state.order[i] ?? ""];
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

export function SidebarMark({ person }: { person: Person }) {
  const connection = useConnection();
  const status = useStatus().data;
  const signedIn =
    status === undefined ||
    Object.values(status).some((provider) => provider.state === "signed_in");
  const live = liveStore(person.id);
  const working = useStore(live, isRunning);
  const turn = useStore(live, lastTurn);
  const chosen = useStore(live, chosenFace);
  const emptyChat = useStore(
    live,
    (state) => state.status === "open" && state.order.length === 0,
  );
  const reading = useStore(live, (state) =>
    Object.values(state.entries).some(
      (entry) => entry.activity === "reading" && entry.status === "running",
    ),
  );

  // A reply or a reading that ended, with nothing else going on: done for a
  // few seconds. A reply the person stopped, or one that broke off, isn't
  // done; a reading that ends after it still is.
  const wasWorking = useRef(working);
  const wasReading = useRef(reading);
  const [justDone, setJustDone] = useState(false);
  useEffect(() => {
    const replyDone =
      wasWorking.current &&
      !working &&
      lastTurn(live.getState())?.status !== "interrupted";
    const readingDone = wasReading.current && !reading;
    wasWorking.current = working;
    wasReading.current = reading;
    if (working || reading || !(replyDone || readingDone)) return;
    setJustDone(true);
    const over = setTimeout(() => {
      setJustDone(false);
    }, DONE_MS);
    return () => {
      clearTimeout(over);
      setJustDone(false);
    };
  }, [working, reading, live]);

  const mood = moodOf({
    away: connection !== "ok" || !signedIn,
    failed:
      turn !== undefined &&
      (turn.status === "failed" ||
        (turn.status === "interrupted" && turn.endReason !== "stopped")),
    chosen,
    reading,
    working,
    justDone,
    emptyChat,
  });
  return <RufiMark mood={mood} size={36} />;
}
