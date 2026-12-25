// The daily lists on Focus: what needs the person, what is coming up and the
// latest saves.
import type {
  FollowUpNeed,
  RecentChange,
  VisitRow,
  WaitingDocument,
} from "@rufi/contracts/record";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { AskRufi } from "./ask.tsx";
import { dayLine, printedTime } from "./dates.ts";
import type { BoxChip } from "./draft.ts";
import { dueDate, whenDue, type upcoming } from "./due.ts";
import { ListCard } from "./focus-cards.tsx";
import { askRufi } from "./panel.ts";
import { wordsOf } from "./record-words.ts";
import { Receipt } from "./transcript.tsx";

/** One line to read and one quieter; it opens its page. */
function Row({
  to,
  title,
  detail,
  fact,
  ask,
}: {
  to: LinkProps;
  title: string;
  detail: string;
  fact?: string | undefined;
  ask: { label: string; personId: string; chip: BoxChip };
}) {
  return (
    <li className="group relative mx-4 flex min-h-[3.25rem] items-center gap-3 border-t border-line/70 py-1.5 first:border-t-0">
      <span className="min-w-0 flex-1">
        <Link
          {...to}
          className="block text-sm leading-5 font-semibold after:absolute after:-inset-x-2 after:inset-y-0 after:rounded-lg hover:text-accent-ink"
        >
          {title}
        </Link>
        <span className="block text-muted">{detail}</span>
      </span>
      {fact !== undefined && (
        <span className="shrink-0 text-muted tabular-nums">{fact}</span>
      )}
      <AskRufi
        aria-label={ask.label}
        className="relative size-7"
        onClick={() => {
          askRufi(ask.personId, [ask.chip]);
        }}
      />
      <ChevronRight size={14} aria-hidden className="-ml-2 text-mark-ink" />
    </li>
  );
}

function FollowUpItem({
  personId,
  need: { state, followUp },
  now,
}: {
  personId: string;
  need: FollowUpNeed;
  now: Date;
}) {
  const { id, title, due } = followUp;
  return (
    <Row
      to={{
        to: "/people/$personId/follow-ups",
        params: { personId },
        search: { open: id },
      }}
      title={title}
      detail={whenDue(state, due, now)}
      ask={{
        label: `Ask Rufi about this follow-up: ${title}`,
        personId,
        chip: {
          pointer: { type: "record", kind: "follow_up", id },
          label: title,
          detail: "",
        },
      }}
    />
  );
}

/** What a document waits for. */
const waits = (document: WaitingDocument) =>
  document.state === "unread_pages"
    ? "Couldn't be read · try a clearer scan"
    : [
        `${String(document.results)} ${document.results === 1 ? "result" : "results"} read, not saved`,
        document.toCheck > 0 && `${String(document.toCheck)} to check`,
      ]
        .filter(Boolean)
        .join(" · ");

export function NeedsYou({
  personId,
  documents,
  followUps,
  now,
}: {
  personId: string;
  documents: readonly WaitingDocument[];
  followUps: readonly FollowUpNeed[];
  now: Date;
}) {
  return (
    <ListCard
      id="needs-you"
      title="Needs you"
      note={String(documents.length + followUps.length)}
    >
      {documents.map((document) => (
        <Row
          key={document.id}
          to={{
            to: "/people/$personId/documents/$documentId",
            params: { personId, documentId: document.id },
          }}
          title={document.name}
          detail={waits(document)}
          ask={{
            label: `Ask Rufi about this document: ${document.name}`,
            personId,
            chip: {
              pointer: { type: "document", id: document.id },
              label: document.name,
              detail: "",
            },
          }}
        />
      ))}
      {followUps.map((need) => (
        <FollowUpItem key={need.followUp.id} {...{ personId, need, now }} />
      ))}
    </ListCard>
  );
}

/** A planned visit: what it is for, with whom, and when. */
function VisitItem({
  personId,
  visit,
  now,
}: {
  personId: string;
  visit: VisitRow;
  now: Date;
}) {
  const { title, sub } = wordsOf(visit);
  return (
    <Row
      to={{
        to: "/people/$personId/visits/$visitId",
        params: { personId, visitId: visit.id },
      }}
      title={title}
      detail={visit.reason === undefined ? "" : sub}
      fact={visit.date && dueDate(visit.date.date, now)}
      ask={{
        label: `Ask Rufi about this visit: ${title}`,
        personId,
        chip: {
          pointer: { type: "record", kind: "visit", id: visit.id },
          label: title,
          detail: "",
        },
      }}
    />
  );
}

export function ComingUp({
  personId,
  items,
  now,
}: {
  personId: string;
  items: ReturnType<typeof upcoming>;
  now: Date;
}) {
  return (
    <ListCard
      id="coming-up"
      title="Coming up"
      link={{ to: "/people/$personId/follow-ups", params: { personId } }}
    >
      {items.map((need) =>
        "followUp" in need ? (
          <FollowUpItem key={need.followUp.id} {...{ personId, need, now }} />
        ) : (
          <VisitItem key={need.id} {...{ personId, visit: need, now }} />
        ),
      )}
    </ListCard>
  );
}

export function RecentSaves({
  changes,
  now,
}: {
  changes: readonly RecentChange[];
  now: Date;
}) {
  return (
    <ListCard id="recent-saves" title="Recent saves">
      {changes.map((change) => (
        <RecentView key={change.id} change={change} now={now} />
      ))}
    </ListCard>
  );
}

/**
 * A receipt's first line as plain words: where a save from a document
 * came from ("Saved from …"), or its first change and how many more.
 */
export function summaryOf(receipt: string): string {
  const plain = (line: string) =>
    line
      .replace(/^- /, "")
      .replace(/\\(.)|\*/g, (_, kept?: string) => kept ?? "");
  const lines = receipt
    .split("\n")
    .filter((line) => line.trim() !== "" && plain(line) !== "Saved");
  const [first, ...rest] = lines;
  if (first === undefined) return "Saved";
  if (!first.startsWith("- ") || rest.length === 0) return plain(first);
  return `${plain(first)} · and ${String(rest.length)} more`;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** When a save was: "Today 01:45", "Yesterday 18:02", else "18:31 on 3 Sep 2026". */
function savedAt(iso: string, now: Date): string {
  const day = dayLine(iso, now);
  if (day !== "Today" && day !== "Yesterday") {
    return printedTime(iso).replace(/^at /, "");
  }
  const at = new Date(iso);
  return `${day} ${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

/** One recent save: its summary and when, opening the receipt in full. */
function RecentView({ change, now }: { change: RecentChange; now: Date }) {
  return (
    <li className="mx-4 border-t border-line/70 py-1.5 first:border-t-0">
      <details>
        <summary className="cursor-pointer list-none rounded-lg [&::-webkit-details-marker]:hidden">
          <span className="block truncate text-sm leading-5 font-semibold">
            {summaryOf(change.receipt)}
          </span>
          <span className="block truncate text-muted">
            {savedAt(change.at, now)}
          </span>
        </summary>
        <div className="my-2 rounded-xl border border-line bg-side px-3 py-2">
          <Receipt text={change.receipt} />
        </div>
      </details>
    </li>
  );
}
