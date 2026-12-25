// An item of the record, open: what it says, then the same three parts for
// every kind: what it is linked to, its proof, and one line of history that
// opens to each change.
import type {
  RecordChange,
  RecordDetail,
  RecordRow,
  ShownRow,
} from "@rufi/contracts/record";
import type { ReactNode } from "react";
import { printedDate, printedDay, printedTime } from "./dates.ts";
import { visitTitle } from "./due.ts";
import { Facts, ItemHead, LinkedRow, Part } from "./panes.tsx";
import { askRufi } from "./panel.ts";
import { Proof } from "./proof.tsx";
import { useRecordDetail } from "./reads.ts";
import {
  cellsOf,
  chipOf,
  dated,
  isBad,
  linkOf,
  linkTo,
  nounNamed,
  nounOf,
  span,
  STATUS,
} from "./record-words.ts";
import { Problem } from "./ui.tsx";

/** A field's value in a change, as a person reads it. */
function valueOf(value: unknown): string {
  if (value === undefined || value === null) return "not known";
  if (typeof value === "object" && "date" in value) {
    return printedDate(String(value.date));
  }
  if (typeof value === "object" && "kind" in value) return "another record";
  if (value === "next_visit") return "the next visit";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value)) return value.join(", ");
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : JSON.stringify(value);
}

const ACTIONS: Record<RecordChange["action"], string> = {
  add: "Added",
  change: "Changed",
  remove: "Removed",
  restore: "Put back",
  link: "Another source added",
  unlink: "A source taken off",
};

/** An item's saves: the first and the latest on one line, all of them opened. */
function History({ history }: { history: readonly RecordChange[] }) {
  const first = history[0];
  const last = history.at(-1);
  if (!first || !last) {
    return (
      <p className="mt-5 text-muted">
        No saves yet: it came before Rufi kept them.
      </p>
    );
  }
  return (
    <details className="mt-5 text-muted">
      <summary className="w-fit cursor-pointer rounded-md hover:text-ink">
        History · {ACTIONS[first.action]} {printedDay(first.at)}
        {last !== first &&
          `, ${ACTIONS[last.action].toLowerCase()} ${printedDay(last.at)}`}
      </summary>
      <ol className="mt-1.5 pl-4">
        {history.map((change, index) => (
          <li key={`${change.save}:${String(index)}`} className="py-0.5">
            {printedTime(change.at)} ·{" "}
            <span className="text-ink">{ACTIONS[change.action]}</span>
            {change.action === "add" &&
              (change.fromMessage
                ? ", from your message"
                : change.fromVisit
                  ? ", from a visit"
                  : ", from a document")}
            {change.fields.map((field) => (
              <span key={field.field} className="block pl-4">
                {field.field.replaceAll("_", " ")} {valueOf(field.before)} →{" "}
                <span className="text-ink">{valueOf(field.after)}</span>
              </span>
            ))}
          </li>
        ))}
      </ol>
    </details>
  );
}

const labelOf = (version: ShownRow) =>
  isBad(version) ? "Can't show this row." : cellsOf(version).title;

/** What every item ends with, from its detail. */
function Ends({
  personId,
  detail,
}: {
  personId: string;
  detail: RecordDetail;
}) {
  const { row, sources, linked = [], fromVisit = [], history } = detail;
  const shown = new Set(fromVisit.map((saved) => saved.id));
  const about =
    !isBad(row) && row.kind === "follow_up" && row.about
      ? row.about.id
      : undefined;
  const others = linked.filter(({ id }) => !shown.has(id) && id !== about);
  return (
    <>
      {(fromVisit.length > 0 || others.length > 0) && (
        <Part title="Linked">
          <ul className="border-b border-line/70">
            {fromVisit.map((saved) =>
              isBad(saved) ? (
                <LinkedRow
                  key={saved.id}
                  to={undefined}
                  kind=""
                  title="Can't show this row."
                />
              ) : (
                <LinkedRow
                  key={saved.id}
                  to={linkOf(personId, saved)}
                  kind={nounOf(saved)}
                  title={cellsOf(saved).title}
                  fact={cellsOf(saved).status}
                />
              ),
            )}
            {others.map(({ kind, id, label }) => (
              <LinkedRow
                key={id}
                to={linkTo(personId, kind, id)}
                kind={nounNamed(kind)}
                title={label}
              />
            ))}
          </ul>
        </Part>
      )}
      {detail.replaces && (
        <p className="mt-5 text-muted">
          Replaces {labelOf(detail.replaces)} (the earlier version, kept)
        </p>
      )}
      {detail.replacedBy && (
        <p className="mt-5 text-muted">
          Replaced by {labelOf(detail.replacedBy)}
        </p>
      )}
      <Proof personId={personId} sources={sources} />
      <History history={history} />
    </>
  );
}

/** A record's detail by kind and id, handed to `children` once it is read. */
export function ItemEnds({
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
      <div className="mt-6">
        <Problem error={detail.error} retry={() => void detail.refetch()} />
      </div>
    ) : null;
  }
  return (
    <>
      {detail.data.removed && (
        <p className="mt-5 text-muted">Removed from your health record.</p>
      )}
      <Ends personId={personId} detail={detail.data} />
    </>
  );
}

const capital = (text: string | undefined) =>
  text === undefined || text === "" || text === "unknown"
    ? undefined
    : text.charAt(0).toUpperCase() + text.slice(1);

/** What an item says under its heading, and its facts, by kind. */
function saysOf(row: RecordRow): {
  title: string;
  state: string | undefined;
  facts: [string, ReactNode][];
} {
  const { title } = cellsOf(row);
  switch (row.kind) {
    case "condition":
      return {
        title,
        state: [STATUS[row.status], row.certainty]
          .filter((word) => word !== undefined && word !== "unknown")
          .join(" · "),
        facts: [
          ["Since", dated(row.recognised)],
          ["Resolved", dated(row.resolved)],
          ["Notes", row.details],
        ],
      };
    case "symptom":
      return {
        title,
        state: STATUS[row.status],
        facts: [
          ["When", capital(span(row.onset, row.ended))],
          ["Where", row.location],
          ["How bad", row.severity],
          ["Pattern", row.intermittent === true && "Comes and goes"],
          ["Notes", row.details],
        ],
      };
    case "allergy":
      return {
        title,
        state: [STATUS[row.status], row.certainty]
          .filter((word) => word !== undefined && word !== "unknown")
          .join(" · "),
        facts: [
          ["Reaction", row.reaction],
          ["Reacted", dated(row.reacted)],
        ],
      };
    case "care_event":
      return {
        title,
        state: [capital(row.type), STATUS[row.status]]
          .filter(Boolean)
          .join(" · "),
        facts: [
          ["Date", dated(row.date)],
          ["Where", row.provider],
          ["Notes", row.details],
        ],
      };
    case "visit":
      return {
        title: row.reason ?? visitTitle(row),
        state:
          row.reason === undefined
            ? undefined
            : [row.doctor, row.place].filter(Boolean).join(" · "),
        facts: [
          [
            "When",
            row.ended === undefined
              ? dated(row.date)
              : `${dated(row.date) ?? "?"} to ${dated(row.ended) ?? ""}`,
          ],
          [
            "Status",
            row.status === "completed" ? undefined : STATUS[row.status],
          ],
          ["Setting", capital(row.setting)],
        ],
      };
    case "none_known":
      return { title, state: cellsOf(row).date, facts: [] };
    case "follow_up":
    case "medicine_use":
    case "profile":
    case "result":
    case "test":
    case "thread":
      return { title, state: cellsOf(row).status, facts: [] };
  }
}

/** A record open in the item pane; `children`: what its kind adds. */
export function RecordItem({
  personId,
  row,
  children,
}: {
  personId: string;
  row: RecordRow;
  children?: ReactNode;
}) {
  const { title, state, facts } = saysOf(row);
  return (
    <>
      <ItemHead
        title={title}
        onAsk={() => {
          askRufi(personId, [chipOf(row)]);
        }}
      >
        {state}
      </ItemHead>
      <Facts facts={facts} />
      {children}
      <ItemEnds personId={personId} kind={row.kind} id={row.id} />
    </>
  );
}
