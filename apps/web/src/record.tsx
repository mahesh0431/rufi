// A page of the person's health record: conditions, visits, allergies,
// symptoms and care events. A list by what applies now, then the rest,
// more as the person scrolls; a row opens beside it (./panes.tsx). Labs,
// Vitals and Medicines have pages of their own. The page only shows:
// changes start in the chat, with Ask Rufi on a row.
import type { Person } from "@rufi/contracts";
import type {
  PageKind,
  RecordRow,
  ShownRow,
  VisitRow,
} from "@rufi/contracts/record";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef } from "react";
import { AskRufiEmpty } from "./ask.tsx";
import { BadRow, ListRow, PageHead, Panes, Part, RowGroup } from "./panes.tsx";
import { askRufi } from "./panel.ts";
import { KIND_TITLES } from "./record-kinds.ts";
import { RecordItem } from "./record-item.tsx";
import { chipOf, isBad, linkOf, STATUS, wordsOf } from "./record-words.ts";
import { useRecordDetail, useRecordPages } from "./reads.ts";
import { ConditionThread } from "./threads.tsx";
import { Marked } from "./transcript.tsx";
import { Button, EmptyState, Problem } from "./ui.tsx";

/** The kinds this page shows. */
export type ListedKind = Exclude<
  PageKind,
  "lab_result" | "measurement" | "medicine_use"
>;

/** Which part of the list a row is in. */
function groupOf(row: RecordRow): string {
  switch (row.kind) {
    case "visit":
      return row.status === "completed"
        ? (row.date?.date.slice(0, 4) ?? "No date")
        : (STATUS[row.status] ?? "");
    case "care_event":
      return row.status === "planned"
        ? "Planned"
        : (row.date?.date.slice(0, 4) ?? "No date");
    case "condition":
    case "symptom":
    case "allergy":
      return STATUS[row.status] ?? "Not known";
    case "follow_up":
    case "medicine_use":
    case "none_known":
    case "profile":
    case "result":
    case "test":
    case "thread":
      return "";
  }
}

/**
 * A kind's page; `opened`: the id of the row open beside it, which may be
 * further down than what is loaded.
 */
export function RecordPage({
  person,
  kind,
  opened,
  proceduresOnly = false,
}: {
  person: Person;
  proceduresOnly?: boolean;
  kind: ListedKind;
  opened?: string | undefined;
}) {
  const pages = useRecordPages(person.id, kind);
  const navigate = useNavigate();
  const more = useRef<HTMLButtonElement | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;

  // More load as the end of the list comes into view.
  useEffect(() => {
    const end = more.current;
    if (!end || !hasNextPage) return;
    const seen = new IntersectionObserver((entries) => {
      if (
        entries.some((entry) => entry.isIntersecting) &&
        !isFetchingNextPage
      ) {
        void fetchNextPage();
      }
    });
    seen.observe(end);
    return () => {
      seen.disconnect();
    };
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const rows = (pages.data?.pages ?? [])
    .flatMap((page) => page.groups.flatMap((group) => group.rows))
    .filter(
      (row) =>
        !proceduresOnly ||
        (!isBad(row) && row.kind === "care_event" && row.type === "procedure"),
    );
  // What applies now, or is planned, comes first; the rest stays as it came.
  const FIRST = ["Planned", "Ongoing", "Active"];
  const groups = [
    ...Map.groupBy(rows, (row) => (isBad(row) ? "" : groupOf(row))),
  ].toSorted(
    ([a], [b]) => Number(FIRST.includes(b)) - Number(FIRST.includes(a)),
  );
  const chosen = rows.find((row) => row.id === opened);
  const open = opened !== undefined;
  const title = proceduresOnly ? "Procedures" : KIND_TITLES[kind];
  const close = () =>
    void navigate({
      to: "/people/$personId/record/$kind",
      params: { personId: person.id, kind },
    });

  const line = (row: ShownRow) => {
    if (isBad(row)) return <BadRow key={row.id} />;
    const { title: name, sub, fact } = wordsOf(row);
    const to = linkOf(person.id, row);
    return (
      to && (
        <ListRow
          key={`${row.kind}:${row.id}`}
          to={to}
          chosen={row.id === opened}
          title={name}
          sub={sub}
          fact={fact}
          onAsk={() => {
            askRufi(person.id, [chipOf(row)]);
          }}
        />
      )
    );
  };

  return (
    <Panes
      name={`${person.id}/${kind}`}
      onClose={close}
      itemName={chosen && !isBad(chosen) ? wordsOf(chosen).title : title}
      item={
        opened === undefined ? undefined : (
          <OpenedRecord
            key={opened}
            personId={person.id}
            kind={
              chosen?.kind ??
              // Allergies also shows a statement.
              kind
            }
            id={opened}
          />
        )
      }
      list={
        <>
          <PageHead title={title} narrow={open} />
          {pages.error && (
            <div className="mb-3 px-5">
              <Problem error={pages.error} retry={() => void pages.refetch()} />
            </div>
          )}
          {pages.data !== undefined && rows.length === 0 && !hasNextPage && (
            <EmptyState action={<AskRufiEmpty personId={person.id} />}>
              Nothing here yet.
            </EmptyState>
          )}
          {groups.map(([group, shown]) =>
            group === "" ? (
              <ul key="">{shown.map(line)}</ul>
            ) : (
              <RowGroup key={group} title={group}>
                {shown.map(line)}
              </RowGroup>
            ),
          )}
          {hasNextPage && (
            <div className="mt-2 text-center">
              <Button
                ref={more}
                icon={ChevronDown}
                onClick={() => void fetchNextPage()}
                busy={isFetchingNextPage && "Loading…"}
              >
                Show more
              </Button>
            </div>
          )}
        </>
      }
    />
  );
}

/** The open record, read by its own detail: it may not be in the list yet. */
function OpenedRecord({
  personId,
  kind,
  id,
}: {
  personId: string;
  kind: string;
  id: string;
}) {
  const detail = useRecordDetail(personId, kind, id);
  if (detail.data === undefined) {
    return detail.error ? (
      <Problem error={detail.error} retry={() => void detail.refetch()} />
    ) : null;
  }
  const { row, linked = [] } = detail.data;
  if (isBad(row)) {
    return <p className="text-muted italic">Can't show this row.</p>;
  }
  const thread = linked.find((link) => link.kind === "thread");
  return (
    <RecordItem personId={personId} row={row}>
      {row.kind === "visit" && <VisitWords row={row} />}
      {row.kind === "condition" && thread && (
        <ConditionThread personId={personId} threadId={thread.id} />
      )}
    </RecordItem>
  );
}

/** The doctor's words as written. */
function VisitWords({ row }: { row: VisitRow }) {
  if (row.as_written === undefined) return null;
  return (
    <Part title="The doctor's words">
      <article className="reply max-w-[640px] text-sm whitespace-pre-line [&>:first-child]:mt-0">
        <Marked text={row.as_written} links={false} />
      </article>
    </Part>
  );
}
