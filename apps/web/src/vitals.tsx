// Vitals: each body measurement once. Blood pressure and weight have the
// clinic's readings and the ones a device took at home on one chart, each
// with its own latest value and where it came from.
import type { Person } from "@rufi/contracts";
import type { VitalReading, Vitals } from "@rufi/contracts/record";
import { useNavigate } from "@tanstack/react-router";
import { AskRufiEmpty } from "./ask.tsx";
import type { ChartPoint } from "./chart-drawing.ts";
import { Chart, ChartKey, MiniChart, pointsOf, rangeOf } from "./chart.tsx";
import { printedDate, shortDate } from "./dates.ts";
import { ItemHead, ListRow, PageHead, Panes, Part, Unit } from "./panes.tsx";
import { askRufi } from "./panel.ts";
import { useVitals } from "./reads.ts";
import { ItemEnds } from "./record-item.tsx";
import { chipOf, dated, firstResult, isBad } from "./record-words.ts";
import { Values } from "./labs.tsx";
import { EmptyState, Problem, Tag } from "./ui.tsx";

type Vital = Vitals["vitals"][number];

const HOME_SHOWN = 7;

/** A home reading as its device gave it, to one decimal: "123/78", "72". */
const readingText = ({ value, second }: VitalReading) => {
  const one = (n: number) => String(Math.round(n * 10) / 10);
  return second === undefined ? one(value) : `${one(value)}/${one(second)}`;
};

const homePoints = (home: readonly VitalReading[]): ChartPoint[] =>
  home
    .map((reading) => ({
      date: reading.at,
      value: reading.value,
      ...(reading.second !== undefined && { second: reading.second }),
      text: readingText(reading),
    }))
    .toReversed();

/** Its latest value in the record, and its latest from home. */
const latestOf = (vital: Vital) => ({
  clinic: firstResult(vital.values?.map(({ row }) => row) ?? []),
  home: vital.home[0],
});

/** A vital's newest reading, from either: for its row, and My Health. */
export function newestOf(vital: Vital) {
  const { clinic, home } = latestOf(vital);
  if (home && home.at >= (clinic?.measured?.date ?? "")) {
    return {
      text: readingText(home),
      unit: vital.unit,
      date: home.at.slice(0, 10),
      where: "Home",
      flag: undefined,
    };
  }
  return (
    clinic && {
      text: clinic.value,
      unit: clinic.unit,
      date: clinic.measured?.date.slice(0, 10),
      where: vital.home.length > 0 ? "Clinic" : undefined,
      flag: clinic.flag,
    }
  );
}

/** `opened`: a vital's key, its test's id, or one of its values. */
export function VitalsPage({
  person,
  opened,
}: {
  person: Person;
  opened?: string | undefined;
}) {
  const read = useVitals(person.id);
  const navigate = useNavigate();
  const vitals = read.data?.vitals ?? [];
  const chosen = vitals.find(
    ({ key, test, values }) =>
      opened !== undefined &&
      (key === opened ||
        test?.id === opened ||
        values?.some(({ row }) => row.id === opened)),
  );
  return (
    <Panes
      name={`${person.id}/vitals`}
      itemName={chosen?.name}
      onClose={() =>
        void navigate({
          to: "/people/$personId/record/$kind",
          params: { personId: person.id, kind: "measurement" },
        })
      }
      item={
        chosen && (
          <VitalItem
            key={chosen.key}
            personId={person.id}
            vital={chosen}
            opened={opened}
          />
        )
      }
      list={
        <>
          <PageHead title="Vitals" narrow={chosen !== undefined} />
          {read.error && (
            <Problem error={read.error} retry={() => void read.refetch()} />
          )}
          {read.data !== undefined && vitals.length === 0 && (
            <EmptyState action={<AskRufiEmpty personId={person.id} />}>
              Nothing here yet.
            </EmptyState>
          )}
          {vitals.length > 0 && (
            <ul>
              {vitals.map((vital) => {
                const newest = newestOf(vital);
                const { test } = vital;
                return (
                  <ListRow
                    key={vital.key}
                    to={{
                      to: "/people/$personId/record/$kind",
                      params: { personId: person.id, kind: "measurement" },
                      search: { open: vital.key },
                    }}
                    chosen={vital === chosen}
                    title={vital.name}
                    sub={[newest?.where, newest?.date && shortDate(newest.date)]
                      .filter(Boolean)
                      .join(", ")}
                    tag={newest?.flag}
                    chart={
                      <MiniChart
                        points={
                          vital.line && vital.line.length > 1
                            ? pointsOf(vital.line)
                            : homePoints(vital.home)
                        }
                        width={60}
                        height={26}
                      />
                    }
                    value={
                      newest && (
                        <>
                          {newest.text} <Unit>{newest.unit}</Unit>
                        </>
                      )
                    }
                    {...(test &&
                      !isBad(test) && {
                        onAsk: () => {
                          askRufi(person.id, [chipOf(test)]);
                        },
                      })}
                  />
                );
              })}
            </ul>
          )}
        </>
      }
    />
  );
}

function Hero({
  value,
  unit,
  from,
  flag,
}: {
  value: string;
  unit: string | undefined;
  from: string;
  flag?: string | undefined;
}) {
  return (
    <div>
      <p className="flex items-baseline gap-2">
        <strong className="text-[2.25rem] leading-10 font-bold tracking-tight tabular-nums">
          {value}
        </strong>
        <Unit>{unit}</Unit>
        {flag !== undefined && <Tag>{flag}</Tag>}
      </p>
      <p className="text-sm text-muted">{from}</p>
    </div>
  );
}

function VitalItem({
  personId,
  vital,
  opened,
}: {
  personId: string;
  vital: Vital;
  opened: string | undefined;
}) {
  const { test, values = [], line = [], home, name, unit } = vital;
  const { clinic, home: latestHome } = latestOf(vital);
  const range = rangeOf(
    values.map(({ row }) => row),
    unit,
  );
  const both = home.length > 0 && values.length > 0;
  return (
    <>
      <ItemHead
        title={name}
        onAsk={() => {
          askRufi(personId, test && !isBad(test) ? [chipOf(test)] : []);
        }}
      >
        {both ? "Clinic and home" : home.length > 0 ? "Home" : undefined}
      </ItemHead>
      <div className="mt-3 mb-3 flex flex-wrap gap-x-14 gap-y-3">
        {clinic && (
          <Hero
            value={clinic.value}
            unit={clinic.unit}
            flag={clinic.flag}
            from={[both && "Clinic", dated(clinic.measured)]
              .filter(Boolean)
              .join(" · ")}
          />
        )}
        {latestHome && (
          <Hero
            value={readingText(latestHome)}
            unit={unit}
            from={`Home · ${printedDate(latestHome.at.slice(0, 10))}`}
          />
        )}
      </div>
      <ChartKey range={range} home={both} />
      {line.length + home.length > 1 && (
        <Chart
          title={unit === undefined ? name : `${name} (${unit})`}
          points={pointsOf(line)}
          home={homePoints(home)}
          {...(range && { range })}
        />
      )}
      {values.length > 0 && (
        <Values
          personId={personId}
          values={values}
          unit={unit}
          opened={opened}
          {...(both && { title: "At the clinic" })}
        />
      )}
      {home.length > 0 && (
        <Part
          title="At home"
          note={
            home.length > HOME_SHOWN
              ? `latest ${String(HOME_SHOWN)} of ${String(home.length)} readings`
              : `${String(home.length)} ${home.length === 1 ? "reading" : "readings"}`
          }
        >
          <ul className="border-b border-line/70">
            {home.slice(0, HOME_SHOWN).map((reading) => (
              <li
                key={reading.id}
                className="flex min-h-9 items-center gap-3 border-t border-line/70"
              >
                <span className="w-36 text-sm font-semibold tabular-nums">
                  {readingText(reading)}
                </span>
                <span aria-hidden className="w-14 shrink-0" />
                <span className="w-40 text-muted tabular-nums">
                  {printedDate(reading.at)}
                </span>
                <span className="flex-1 truncate text-right text-muted">
                  {reading.device}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {test && <ItemEnds personId={personId} kind="test" id={test.id} />}
    </>
  );
}
