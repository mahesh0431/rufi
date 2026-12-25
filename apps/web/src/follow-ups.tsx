// The person's follow-ups by when they are due (docs/help/follow-ups.md):
// overdue, due now, coming up, later, at the next visit, no date, then done
// and dropped. Where each stands is the core's due rules, read each minute
// while the page shows, so it crosses midnight by itself. A follow-up opens
// beside the list, with the record it is about. The page only shows:
// changes start in the chat, with Ask Rufi on a row.
import type { Person } from "@rufi/contracts";
import type { FollowUpRow, FollowUps } from "@rufi/contracts/record";
import { useNavigate } from "@tanstack/react-router";
import { whenDue } from "./due.ts";
import {
  BadRow,
  Facts,
  ItemHead,
  LinkedRow,
  ListRow,
  PageHead,
  Panes,
  Part,
  RowGroup,
} from "./panes.tsx";
import { askRufi } from "./panel.ts";
import { ItemEnds } from "./record-item.tsx";
import { cellsOf, chipOf, isBad, linkOf, nounOf } from "./record-words.ts";
import { useFollowUps, useRecordDetail } from "./reads.ts";
import { EmptyState, Problem } from "./ui.tsx";

type Group = FollowUps["groups"][number]["group"];

const HEADINGS: Record<Group, string> = {
  overdue: "Overdue",
  due: "Due now",
  coming_up: "Coming up",
  later: "Later",
  next_visit: "At the next visit",
  no_date: "No date",
  done: "Done",
  dropped: "Dropped",
};

/** When it is due, without the word its group already says. */
const dueIn = (group: Group, row: FollowUpRow, now: Date) =>
  group === "next_visit" || group === "no_date"
    ? undefined
    : whenDue(group, row.due, now)
        .replace(/^Overdue · was /, "")
        .replace(/^was /i, "")
        .replace(/^due /i, "");

const capital = (text: string | undefined) =>
  text && text.charAt(0).toUpperCase() + text.slice(1);

export function FollowUpsPage({
  person,
  opened,
}: {
  person: Person;
  /** The follow-up open beside the list. */
  opened?: string | undefined;
}) {
  const followUps = useFollowUps(person.id);
  const navigate = useNavigate();
  // Today and tomorrow as of this read, which comes each minute.
  const now = new Date(followUps.dataUpdatedAt);
  const groups = followUps.data?.groups ?? [];
  const chosen = groups
    .flatMap(({ group, rows }) =>
      rows.flatMap((row) =>
        !isBad(row) && row.kind === "follow_up" ? [{ group, row }] : [],
      ),
    )
    .find(({ row }) => row.id === opened);
  return (
    <Panes
      name={`${person.id}/follow-ups`}
      itemName={chosen?.row.title}
      onClose={() =>
        void navigate({
          to: "/people/$personId/follow-ups",
          params: { personId: person.id },
        })
      }
      item={
        chosen && (
          <FollowUpItem
            key={chosen.row.id}
            personId={person.id}
            group={chosen.group}
            row={chosen.row}
            now={now}
          />
        )
      }
      list={
        <>
          <PageHead title="Follow-ups" narrow={chosen !== undefined} />
          {followUps.error && (
            <Problem
              error={followUps.error}
              retry={() => void followUps.refetch()}
            />
          )}
          {followUps.data !== undefined && groups.length === 0 && (
            <EmptyState>
              Nothing to come back to yet. When a report or you mention a
              recheck, Rufi offers to add it here.
            </EmptyState>
          )}
          {groups.map(({ group, rows }) => (
            <RowGroup
              key={group}
              title={HEADINGS[group]}
              count={group === "coming_up" ? "next 30 days" : undefined}
            >
              {rows.map((row) =>
                isBad(row) || row.kind !== "follow_up" ? (
                  <BadRow key={row.id} />
                ) : (
                  <ListRow
                    key={row.id}
                    to={{
                      to: "/people/$personId/follow-ups",
                      params: { personId: person.id },
                      search: { open: row.id },
                    }}
                    chosen={row.id === opened}
                    title={row.title}
                    sub={row.outcome}
                    fact={capital(dueIn(group, row, now))}
                    onAsk={() => {
                      askRufi(person.id, [chipOf(row)]);
                    }}
                  />
                ),
              )}
            </RowGroup>
          ))}
        </>
      }
    />
  );
}

function FollowUpItem({
  personId,
  group,
  row,
  now,
}: {
  personId: string;
  group: Group;
  row: FollowUpRow;
  now: Date;
}) {
  return (
    <>
      <ItemHead
        title={row.title}
        onAsk={() => {
          askRufi(personId, [chipOf(row)]);
        }}
      >
        {[
          group === "done" ? "Done" : group === "dropped" ? "Dropped" : null,
          whenDue(group, row.due, now),
        ]
          .filter(Boolean)
          .join(" · ")}
      </ItemHead>
      <Facts facts={[["Outcome", row.outcome]]} />
      {row.about && (
        <Part title="About">
          <ul className="border-b border-line/70">
            <About
              personId={personId}
              kind={row.about.kind}
              id={row.about.id}
            />
          </ul>
        </Part>
      )}
      <ItemEnds personId={personId} kind="follow_up" id={row.id} />
    </>
  );
}

/**
 * The record a follow-up is about, by its label and date, read through the
 * record's own detail. A result amended since keeps the values the
 * follow-up was about, says what it was amended to, and opens the current
 * one, following each amendment; `said` is the label of the record the
 * follow-up names, once an amendment is followed.
 */
function About({
  personId,
  kind,
  id,
  said,
}: {
  personId: string;
  kind: string;
  id: string;
  said?: string;
}) {
  const detail = useRecordDetail(personId, kind, id);
  const row = detail.data?.row;
  if (row === undefined || isBad(row)) {
    return detail.error || row ? (
      <LinkedRow
        to={undefined}
        kind="Record"
        title="A record Rufi can't show"
      />
    ) : null;
  }
  const cells = cellsOf(row);
  const newer = detail.data?.replacedBy;
  if (newer !== undefined && !isBad(newer)) {
    return (
      <About
        personId={personId}
        kind={kind}
        id={newer.id}
        said={said ?? cells.title}
      />
    );
  }
  const removed = detail.data?.removed === true;
  return (
    <LinkedRow
      to={removed ? undefined : linkOf(personId, row)}
      kind={nounOf(row)}
      title={`${
        said === undefined
          ? cells.title
          : `${said} · amended to ${cells.value ?? cells.title}`
      }${removed ? " (removed from your health record)" : ""}`}
      fact={cells.date}
    />
  );
}
