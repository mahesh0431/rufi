// The provider boundary's contract: one suite that every adapter runs, on
// its own fixtures, through a harness that makes its provider behave as each
// case needs. What the agent system relies on is checked here once, so no
// part of it has to know which provider runs an agent.
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  Missing,
  NotOpened,
  type Conversation,
  type Input,
  type OpenOptions,
  type ProviderAdapter,
  type ProviderEvent,
} from "../src/provider.ts";

/** What the provider answers whenever a turn ends normally. */
export const ANSWER = "Asha's TSH was 5.8 mIU/L on 12 March.";

/** How the provider behaves in a case; anything not said is the default. */
export interface Script {
  /** Its sign-in is there (the default), or not. */
  signedIn?: boolean;
  /** A resume of a conversation it has fails, as if it couldn't open now. */
  resumeFails?: boolean;
  /** A turn's start: taken (the default), refused, or taken with its answer lost. */
  start?: "takes" | "refuses" | "loses_reply";
  /**
   * What a turn does once started. Answers: ANSWER at once (the default).
   * Runs: until stopped. Fails, or hits the usage limit (with a reset time),
   * or its process dies. Renews: its sign-in is renewed during it, then it answers.
   * Renewal fails: its sign-in can't be renewed during it.
   */
  turn?:
    | "answers"
    | "runs"
    | "fails"
    | "usage_limit"
    | "dies"
    | "renews"
    | "renewal_fails";
  /**
   * A steer into a running turn: taken (the default), taken with its answer
   * lost, or taken as the start of the next turn as the running one ends.
   */
  steer?: "takes" | "loses_reply" | "starts_next";
  /** It ignores an interrupt. */
  ignoresInterrupt?: boolean;
  /** Before it answers, a step whose result holds a picture: these bytes, base64. */
  picture?: string;
  /** Before it answers, a question for whoever sent its input. */
  question?: { title: string; options: string[] };
}

/** One case's adapter, and how its conversations open. */
export interface Setup {
  adapter: ProviderAdapter;
  options: Pick<OpenOptions, "cwd" | "model" | "effort" | "tools">;
  /** Ends what the harness started beside the adapter. */
  close?: () => Promise<void>;
}

const CASES = {
  turn: "a turn's events come between its start and end, and it ends done with its answer",
  resume:
    "resumes a conversation by its reference, and a missing one is Missing",
  signedOut: "signed out, an input is never delivered, and the reason says so",
  steer: "delivers a steer into a running turn, and refuses one after it ended",
  stop: "Stop ends a turn as stopped, even when the provider ignores the interrupt",
  fails: "a failed turn and a dead provider process both end the turn failed",
  callIdAndPictures:
    "extracts a call's id from _meta and leaves picture bytes out of events",
} as const;

export type Case = keyof typeof CASES;

export interface Harness {
  /** A fresh adapter whose provider behaves as `script` says. */
  setUp: (script: Script) => Promise<Setup>;
  /**
   * The `_meta` the provider sends with call `call` it makes to Rufi's tools
   * from `turn` of `conversation`, as it would.
   */
  callMeta: (
    conversation: Conversation,
    turn: string,
    call: string,
  ) => Promise<unknown>;
  /** Cases this provider never gets into, with why: skipped. */
  cannot?: Partial<Record<Case, string>>;
  /** Cases the adapter doesn't meet yet, with the change that will: to do. */
  pending?: Partial<Record<Case, string>>;
}

/** How long a case may take: a provider process is slow to start on CI. */
const CASE_MS = 30_000;
/** How long Rufi waits for an event before the case fails. */
const UNTIL_MS = 15_000;

/** Any text with words in it, in an expected value. */
const someText = () => expect.stringMatching(/\S/) as string;

const input = (id: string, text = "What was Asha's last TSH?"): Input => ({
  id,
  parts: [text],
});

/** The events of one conversation, as they came. */
function recorder() {
  const events: ProviderEvent[] = [];
  return {
    events,
    onEvent: (event: ProviderEvent) => {
      events.push(event);
    },
    /** The first event that `pick` takes, once it has come. */
    async until<T>(pick: (event: ProviderEvent) => T | undefined): Promise<T> {
      const deadline = Date.now() + UNTIL_MS;
      for (;;) {
        for (const event of events) {
          const found = pick(event);
          if (found !== undefined) return found;
        }
        if (Date.now() > deadline) {
          throw new Error("The event didn't come.");
        }
        await sleep(10);
      }
    },
  };
}

const startedBy = (id: string) => (event: ProviderEvent) =>
  event.type === "turnStarted" && event.inputs.includes(id)
    ? event.turn
    : undefined;

const endOf = (turn: string) => (event: ProviderEvent) =>
  event.type === "turnEnded" && event.turn === turn ? event.end : undefined;

export function providerContract(name: string, harness: Harness): void {
  describe(`${name} meets the provider boundary`, () => {
    const setups: Setup[] = [];
    afterEach(async () => {
      for (const setup of setups.splice(0)) {
        await setup.adapter.close();
        await setup.close?.();
      }
    });

    /** A case's adapter, with one conversation's events and how to open it. */
    async function begin(script: Script = {}) {
      const setup = await harness.setUp(script);
      setups.push(setup);
      const recorded = recorder();
      const { model, effort } = setup.options;
      const open = (more: Partial<OpenOptions> = {}) =>
        setup.adapter.open({
          ...setup.options,
          instructions: "Answer briefly.",
          onEvent: recorded.onEvent,
          ...more,
        });
      /** Starts a turn with `id`; its reference, once it has started. */
      const start = async (conversation: Conversation, id: string) => {
        expect(
          await conversation.startTurn({ input: input(id), model, effort }),
        ).toEqual({ status: "delivered" });
        return recorded.until(startedBy(id));
      };
      return { ...setup, ...recorded, open, start };
    }

    function test(key: Case, body: () => Promise<void>): void {
      const cannot = harness.cannot?.[key];
      const pending = harness.pending?.[key];
      if (cannot) it.skip(`${CASES[key]} (never: ${cannot})`, body);
      else if (pending) it.todo(`${CASES[key]} (pending: ${pending})`);
      else it(CASES[key], body, CASE_MS);
    }

    test("turn", async () => {
      const run = await begin();
      const conversation = await run.open();
      const turn = await run.start(conversation, "message-1");
      const end = await run.until(endOf(turn));
      expect(end).toEqual({ status: "done", answer: ANSWER });
      const mine = run.events.filter((event) => event.turn === turn);
      expect(mine[0]).toEqual({
        type: "turnStarted",
        turn,
        inputs: ["message-1"],
      });
      expect(mine.at(-1)).toEqual({ type: "turnEnded", turn, end });
      expect(mine.filter((event) => event.type === "turnEnded")).toHaveLength(
        1,
      );
    });

    test("resume", async () => {
      const run = await begin();
      const first = await run.open();
      const turn = await run.start(first, "message-1");
      await run.until(endOf(turn));
      await first.close();

      const again = await run.open({ resume: first.ref });
      expect(again.ref).toBe(first.ref);
      const next = await run.start(again, "message-2");
      expect(await run.until(endOf(next))).toEqual({
        status: "done",
        answer: ANSWER,
      });

      await expect(
        run.open({ resume: "0b7e4c1a-5d2f-4e8b-9a6c-3f1d2e4b5a6c" }),
      ).rejects.toBeInstanceOf(Missing);
    });

    test("signedOut", async () => {
      const run = await begin({ signedIn: false });
      const outcome = await run.open().then(
        (conversation) =>
          conversation.startTurn({
            input: input("message-1"),
            model: run.options.model,
            effort: run.options.effort,
          }),
        (error: unknown) => error,
      );
      if (outcome instanceof NotOpened) {
        expect(outcome.reason).toBe("signed_out");
      } else {
        expect(outcome).toEqual({
          status: "not_delivered",
          reason: "signed_out",
          text: someText(),
        });
      }
      expect(
        run.events.filter((event) => event.type === "turnStarted"),
      ).toEqual([]);
    });

    test("steer", async () => {
      const running = await begin({ turn: "runs" });
      const active = await running.open();
      const liveTurn = await running.start(active, "message-1");
      expect(
        await active.steer({
          input: input("steer-1", "And the date?"),
          turn: liveTurn,
        }),
      ).toEqual({ status: "delivered" });

      const ended = await begin();
      const done = await ended.open();
      const finishedTurn = await ended.start(done, "message-1");
      await ended.until(endOf(finishedTurn));
      expect(
        await done.steer({
          input: input("steer-2", "Too late?"),
          turn: finishedTurn,
        }),
      ).toEqual({ status: "not_delivered", text: someText() });
      expect(
        ended.events.filter((event) => event.type === "turnStarted"),
      ).toHaveLength(1);
    });

    test("stop", async () => {
      const normal = await begin({ turn: "runs" });
      const first = await normal.open();
      const turn = await normal.start(first, "message-1");
      await first.stop(turn);
      expect(normal.events.at(-1)).toEqual({
        type: "turnEnded",
        turn,
        end: { status: "stopped" },
      });

      const stuck = await begin({ turn: "runs", ignoresInterrupt: true });
      const second = await stuck.open();
      const stuckTurn = await stuck.start(second, "message-1");
      await second.stop(stuckTurn);
      expect(await stuck.until(endOf(stuckTurn))).toEqual({
        status: "stopped",
      });
    });

    test("fails", async () => {
      const failed = await begin({ turn: "fails" });
      const first = await failed.open();
      expect(
        await failed.until(endOf(await failed.start(first, "message-1"))),
      ).toEqual({ status: "failed", reason: "other", text: someText() });

      const died = await begin({ turn: "dies" });
      const second = await died.open();
      expect(
        await died.until(endOf(await died.start(second, "message-1"))),
      ).toMatchObject({ status: "failed", reason: "process_died" });
    });

    test("callIdAndPictures", async () => {
      const picture = Buffer.from("a fictional page image").toString("base64");
      const run = await begin({ picture });
      const conversation = await run.open();
      const turn = await run.start(conversation, "message-1");
      await run.until(endOf(turn));
      expect(run.events.some((event) => event.type === "step")).toBe(true);
      expect(JSON.stringify(run.events)).not.toContain(picture);

      const meta = await harness.callMeta(conversation, turn, "call-1");
      expect(run.adapter.callOf(meta)).toBe("call-1");
      expect(run.adapter.callOf(meta)).toBe("call-1");
      expect(run.adapter.callOf({})).toBeUndefined();
      expect(run.adapter.callOf(undefined)).toBeUndefined();
    });
  });
}
