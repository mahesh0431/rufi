// The daily lists on Focus: what needs the person, what is coming up and the
// latest saves.
import type {
  FollowUpNeed,
  RecentChange,
  WaitingDocument,
} from "@rufi/contracts/record";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CalendarDays, Clock, Inbox } from "lucide-react";
import type { ReactNode } from "react";
import { AskRufi } from "./ask.tsx";
import { dayLine, printedTime } from "./dates.ts";
import type { BoxChip } from "./draft.ts";
import { whenDue, visitTitle, type upcoming } from "./due.ts";
import { ListCard } from "./focus-cards.tsx";
import { askRufi } from "./panel.ts";
import { Receipt } from "./transcript.tsx";
import { buttonLook, ICON } from "./ui.tsx";

const OPEN = buttonLook({ look: "quiet", shape: "icon" });

/** One line to read and one quieter, then Ask Rufi and Open. */
function Row({
  title,
  detail,
  ask,
  children,
}: {
  title: string;
  detail: string;
  ask: { label: string; personId: string; chip: BoxChip };
  children: ReactNode;
}) {
  return (
    <li className="flex items-center gap-1 border-t border-line py-0.75 first:border-t-0">
      <span className="min-w-0 flex-1 leading-[1.0625rem]">
        <span title={title} className="block truncate font-medium">
          {title}
        </span>
        <span
          title={detail}
          className="block truncate text-[0.6875rem] text-muted"
        >
          {detail}
        </span>
      </span>
      <AskRufi
        aria-label={ask.label}
        onClick={() => {
          askRufi(ask.personId, [ask.chip]);
        }}
      />
      {children}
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
    >
      <Link
        to="/people/$personId/follow-ups"
        params={{ personId }}
        search={{ open: id }}
        aria-label={`Open ${title}`}
        className={OPEN}
      >
        <ArrowUpRight size={ICON} aria-hidden />
      </Link>
    </Row>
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
      icon={Inbox}
      title="Needs you"
      rows={documents.length + followUps.length}
    >
      {documents.map((document) => (
        <Row
          key={document.id}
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
        >
          <Link
            to="/people/$personId/documents/$documentId"
            params={{ personId, documentId: document.id }}
            aria-label={`Open ${document.name}`}
            className={OPEN}
          >
            <ArrowUpRight size={ICON} aria-hidden />
          </Link>
        </Row>
      ))}
      {followUps.map((need) => (
        <FollowUpItem key={need.followUp.id} {...{ personId, need, now }} />
      ))}
    </ListCard>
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
      icon={CalendarDays}
      title="Coming up"
      rows={items.length}
      link={
        <Link
          to="/people/$personId/follow-ups"
          params={{ personId }}
          className="shrink-0 text-xs font-medium text-muted transition-colors hover:text-ink"
        >
          All follow-ups
        </Link>
      }
    >
      {items.map((need) => {
        if ("followUp" in need)
          return (
            <FollowUpItem key={need.followUp.id} {...{ personId, need, now }} />
          );
        const title = visitTitle(need);
        return (
          <Row
            key={need.id}
            title={title}
            detail={whenDue("coming_up", need.date, now)}
            ask={{
              label: `Ask Rufi about this visit: ${title}`,
              personId,
              chip: {
                pointer: { type: "record", kind: "visit", id: need.id },
                label: title,
                detail: "",
              },
            }}
          >
            <Link
              to="/people/$personId/visits/$visitId"
              params={{ personId, visitId: need.id }}
              aria-label={`Open ${title}`}
              className={OPEN}
            >
              <ArrowUpRight size={ICON} aria-hidden />
            </Link>
          </Row>
        );
      })}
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
    <ListCard
      id="recent-saves"
      icon={Clock}
      title="Recent saves"
      rows={changes.length}
    >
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
    <li className="border-t border-line py-0.75 first:border-t-0">
      <details>
        <summary className="cursor-pointer list-none rounded-lg leading-[1.0625rem] [&::-webkit-details-marker]:hidden">
          <span className="block truncate font-medium">
            {summaryOf(change.receipt)}
          </span>
          <span className="block truncate text-[0.6875rem] text-muted">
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
