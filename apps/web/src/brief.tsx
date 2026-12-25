// Visit briefs: the list, and one open beside it: the AI's Markdown as it
// wrote it with its charts, dated, with the Sources Rufi built from the
// records it cites, each opening its record, Copy and View PDF. Under its
// title, where it came from (Rufi builds the line): made by Rufi's AI, on
// which day, from the record up to which save, and not medically validated,
// so a doctor reading it copied or as a PDF knows. View PDF shows the PDF
// Rufi makes of it (core/briefs/pdf.ts): on the Mac in a popup, in the
// iPhone app in Quick Look. A brief never changes; when a later save changed
// the record, the page says so.
import type { Person } from "@rufi/contracts";
import {
  BRIEF_CHANGED,
  type Brief,
  type BriefChart,
  type BriefSource,
} from "@rufi/contracts/briefs";
import { Link, useNavigate } from "@tanstack/react-router";
import { Copy, FileText, Info } from "lucide-react";
import { useEffect, useState } from "react";
import { AskRufiEmpty, AskRufi } from "./ask.tsx";
import { briefText } from "./brief-text.ts";
import type { ChartPoint } from "./chart-drawing.ts";
import { Chart, ChartKey } from "./chart.tsx";
import { printedDate } from "./dates.ts";
import { FilePopup, FileShown } from "./documents.tsx";
import { ListRow, PageHead, Panes } from "./panes.tsx";
import { askRufi, openPanel } from "./panel.ts";
import { useBrief, useBriefs } from "./reads.ts";
import { linkTo } from "./record-words.ts";
import { SettingsLink } from "./settings-link.tsx";
import { Marked } from "./transcript.tsx";
import { Button, EmptyState, Problem } from "./ui.tsx";

/** Visit briefs; `briefId`: the one open beside the list. */
export function BriefsPage({
  person,
  briefId,
}: {
  person: Person;
  briefId?: string;
}) {
  const briefs = useBriefs(person.id);
  const navigate = useNavigate();
  const items = briefs.data ?? [];
  const chosen = items.find(({ id }) => id === briefId);
  return (
    <Panes
      name={`${person.id}/briefs`}
      itemName="Visit brief"
      onClose={() =>
        void navigate({
          to: "/people/$personId/briefs",
          params: { personId: person.id },
        })
      }
      item={
        briefId === undefined ? undefined : (
          <BriefItem
            key={briefId}
            person={person}
            briefId={briefId}
            title={chosen?.title}
          />
        )
      }
      list={
        <>
          <PageHead
            title="Visit briefs"
            narrow={briefId !== undefined}
            actions={
              items.length > 0 && briefId === undefined ? (
                <AskRufi
                  className="opacity-100"
                  onClick={() => {
                    askForOne(person.id);
                  }}
                />
              ) : undefined
            }
          />
          {briefs.error && (
            <Problem error={briefs.error} retry={() => void briefs.refetch()} />
          )}
          {briefs.data !== undefined && items.length === 0 && (
            <EmptyState
              title="No visit briefs yet"
              action={<AskRufiEmpty personId={person.id} />}
            >
              Ask Rufi to prepare a visit brief before an appointment.
            </EmptyState>
          )}
          {items.length > 0 && (
            <ul>
              {items.map((item) => (
                <ListRow
                  key={item.id}
                  to={{
                    to: "/people/$personId/briefs/$briefId",
                    params: { personId: person.id, briefId: item.id },
                  }}
                  chosen={item.id === briefId}
                  title={item.title}
                  sub={[
                    `Made ${printedDate(item.createdAt.slice(0, 10))}`,
                    item.changedSince && "record changed since",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
              ))}
            </ul>
          )}
        </>
      }
    />
  );
}

const askForOne = (personId: string) => {
  askRufi(personId, [], "Prepare a visit brief for my next appointment.");
  openPanel();
};

function BriefItem({
  person,
  briefId,
  title,
}: {
  person: Person;
  briefId: string;
  title: string | undefined;
}) {
  const brief = useBrief(person.id, briefId);
  if (brief.data === undefined) {
    return brief.error ? (
      <Problem error={brief.error} retry={() => void brief.refetch()} />
    ) : null;
  }
  return <Shown brief={brief.data} person={person} title={title} />;
}

/** The brief without its own first heading, which is the page's title. */
const withoutTitle = (markdown: string, title: string | undefined) => {
  const [first = "", ...rest] = markdown.trimStart().split("\n");
  return title !== undefined && /^#+\s/.test(first) && first.includes(title)
    ? rest.join("\n")
    : markdown;
};

function Shown({
  brief,
  person,
  title,
}: {
  brief: Brief;
  person: Person;
  title: string | undefined;
}) {
  const [pdf, setPdf] = useState(false);
  const { charts = [] } = brief;
  return (
    <>
      <header>
        <h2 className="pr-20 text-[1.375rem] leading-[30px] font-bold tracking-tight">
          {title ?? "Visit brief"}
        </h2>
        <p className="mt-0.5 max-w-[640px] text-muted">{brief.origin}</p>
        <div className="mt-3 flex items-center gap-2">
          <Button
            icon={FileText}
            onClick={() => {
              setPdf(true);
            }}
          >
            View PDF
          </Button>
          <CopyButton text={() => briefText(brief)} />
        </div>
      </header>
      {pdf && (
        <FilePopup
          title={<b className="text-[0.875rem]">Visit brief · PDF</b>}
          close={() => {
            setPdf(false);
          }}
        >
          <FileShown
            path={`/api/people/${encodeURIComponent(person.id)}/briefs/${encodeURIComponent(brief.id)}/pdf`}
            mediaType="application/pdf"
            name="Visit brief.pdf"
          />
        </FilePopup>
      )}
      {brief.changedSince && (
        <p
          role="status"
          className="mt-4 flex items-start gap-2.5 rounded-lg bg-hover px-3 py-2.5"
        >
          <Info size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden />
          {BRIEF_CHANGED}
        </p>
      )}
      {/* The words, and the charts beside them where there is room. */}
      <div className="mt-5 grid gap-x-9 gap-y-6 @min-[740px]:grid-cols-[minmax(0,1fr)_minmax(0,356px)]">
        <article
          aria-label="The brief"
          className={`reply text-sm leading-relaxed [&>:first-child]:mt-0 ${charts.length === 0 ? "col-span-full max-w-[640px]" : ""}`}
        >
          <Marked text={withoutTitle(brief.markdown, title)} links={false} />
        </article>
        {charts.length > 0 && <BriefCharts charts={charts} />}
      </div>
      <details className="mt-7">
        <summary className="w-fit cursor-pointer rounded-md text-sm font-semibold">
          Sources{" "}
          <span className="font-normal text-muted">{brief.sources.length}</span>
        </summary>
        <ol className="mt-2 border-b border-line/70">
          {brief.sources.map((source, index) => (
            <li
              // A brief's Sources never change.
              key={index}
              className="grid break-inside-avoid grid-cols-[110px_1fr] gap-x-3 border-t border-line/70 py-2"
            >
              <span className="text-muted">{source.kind}</span>
              <span className="break-words">
                <Cited personId={person.id} source={source} />
                {source.changedSince && (
                  <span className="ml-1.5 text-xs text-muted">
                    changed since
                  </span>
                )}
              </span>
              <span className="col-start-2 line-clamp-2 text-xs break-words text-muted">
                {source.from}
              </span>
            </li>
          ))}
        </ol>
      </details>
    </>
  );
}

/** A value as the brief writes it, or its numbers. */
const pointText = (point: BriefChart["points"][number]) =>
  point.label?.trim() ||
  (point.secondValue === undefined
    ? String(point.value)
    : `${String(point.value)}/${String(point.secondValue)}`);

const pointsOf = (chart: BriefChart): ChartPoint[] =>
  chart.points.map((point) => ({
    date: point.date,
    value: point.value,
    ...(point.secondValue !== undefined && { second: point.secondValue }),
    text: pointText(point),
  }));

/** The brief's charts, as they were when it was made. */
function BriefCharts({ charts }: { charts: readonly BriefChart[] }) {
  return (
    <section aria-label="Trends" className="flex flex-col gap-6">
      {charts.map((chart, index) => {
        const { reference } = chart;
        const unit = chart.unit?.trim();
        const range = reference && {
          ...(reference.low !== undefined && { low: reference.low }),
          ...(reference.high !== undefined && { high: reference.high }),
          text:
            reference.label?.trim() ||
            [reference.low, reference.high]
              .filter((end) => end !== undefined)
              .join("–"),
        };
        return (
          <figure key={`${chart.title}-${String(index)}`}>
            <figcaption className="mb-1 text-sm font-semibold">
              {chart.title}{" "}
              {unit && (
                <span className="text-xs font-normal text-muted">{unit}</span>
              )}
            </figcaption>
            <ChartKey range={range} />
            <Chart
              title={unit ? `${chart.title} (${unit})` : chart.title}
              points={pointsOf(chart)}
              {...(range && { range })}
              height={184}
            />
          </figure>
        );
      })}
    </section>
  );
}

/**
 * A source's record, as a link that opens it on its page (a result on the
 * page of its category, a "no known allergies" statement on Allergies, the
 * profile in Settings › Profile); as
 * words alone when it is no longer in the record.
 */
function Cited({
  personId,
  source: { what, record },
}: {
  personId: string;
  source: BriefSource;
}) {
  const look = "rounded-md text-accent-ink hover:bg-accent-soft";
  if (record?.kind === "profile") {
    return (
      <SettingsLink group="general" className={look}>
        {what}
      </SettingsLink>
    );
  }
  const to = record && linkTo(personId, record.kind, record.id);
  return to ? (
    <Link {...to} className={look}>
      {what}
    </Link>
  ) : (
    what
  );
}

function CopyButton({ text }: { text: () => string }) {
  const [said, setSaid] = useState<"Copied" | "Couldn't copy" | undefined>();
  // What happened shows for two seconds.
  useEffect(() => {
    if (said === undefined) return;
    const timer = setTimeout(() => {
      setSaid(undefined);
    }, 2_000);
    return () => {
      clearTimeout(timer);
    };
  }, [said]);
  return (
    <>
      {/* Kept in place to be read out when it says something; while empty, it
          takes no room. */}
      <span
        role="status"
        className="self-center text-xs text-muted empty:-me-3"
      >
        {said}
      </span>
      <Button
        icon={Copy}
        onClick={() => {
          navigator.clipboard.writeText(text()).then(
            () => {
              setSaid("Copied");
            },
            () => {
              setSaid("Couldn't copy");
            },
          );
        }}
      >
        Copy
      </Button>
    </>
  );
}
