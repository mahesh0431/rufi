// Labs, by test (docs/adr/0028): each of the person's tests once, by
// section, with its latest value as printed; a test opens beside the list
// with its line across every lab and every value, newest first. The page
// only shows: changes start in the chat, with Ask Rufi.
import type { Person } from "@rufi/contracts";
import type { LabTest, ResultRow, TestValue } from "@rufi/contracts/record";
import { lineOf, lineTitle, onTheLine } from "@rufi/contracts/line";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { History } from "lucide-react";
import { useEffect } from "react";
import { AskRufiEmpty } from "./ask.tsx";
import { Chart, ChartKey, MiniChart, pointsOf, rangeOf } from "./chart.tsx";
import {
  BadRow,
  ItemHead,
  ListRow,
  PageHead,
  Panes,
  Part,
  RowGroup,
  Unit,
} from "./panes.tsx";
import { shortDate } from "./dates.ts";
import { askRufi } from "./panel.ts";
import { DocumentChip, SourceChip } from "./proof.tsx";
import { useLabResults, useRecordDetail, useTestPage } from "./reads.ts";
import { ItemEnds } from "./record-item.tsx";
import { chipOf, dated, firstResult, isBad, join } from "./record-words.ts";
import { EmptyState, Problem, Tag } from "./ui.tsx";

/** The heading of the tests with no section. */
const NO_SECTION = "Other tests";

const valuesWord = (n: number) =>
  `${String(n)} ${n === 1 ? "value" : "values"}`;

/** Labs; `testId`: the test open beside the list, `opened` one of its values. */
export function LabsPage({
  person,
  testId,
  opened,
}: {
  person: Person;
  testId?: string;
  opened?: string | undefined;
}) {
  const lab = useLabResults(person.id);
  const navigate = useNavigate();
  const { sections = [], trends = {} } = lab.data ?? {};
  const count = sections.reduce((sum, { tests }) => sum + tests.length, 0);
  const open = testId !== undefined;
  const chosen = sections
    .flatMap(({ tests }) => tests)
    .find(({ test }) => test.id === testId)?.test;
  return (
    <Panes
      name={`${person.id}/labs`}
      itemName={
        chosen && !isBad(chosen) && chosen.kind === "test"
          ? chosen.name
          : "Test"
      }
      onClose={() =>
        void navigate({
          to: "/people/$personId/record/$kind",
          params: { personId: person.id, kind: "lab_result" },
        })
      }
      item={
        testId === undefined ? undefined : (
          <TestItem
            key={testId}
            personId={person.id}
            testId={testId}
            opened={opened}
          />
        )
      }
      list={
        <>
          <PageHead title="Labs" narrow={open}>
            {lab.data &&
              count > 0 &&
              `${String(count)} ${count === 1 ? "test" : "tests"}`}
          </PageHead>
          {lab.error && (
            <Problem error={lab.error} retry={() => void lab.refetch()} />
          )}
          {lab.data !== undefined && count === 0 && (
            <EmptyState action={<AskRufiEmpty personId={person.id} />}>
              Nothing here yet.
            </EmptyState>
          )}
          {sections.map(({ section, tests }) => (
            <RowGroup key={section ?? ""} title={section ?? NO_SECTION}>
              {tests.map((test) => (
                <TestRow
                  key={test.test.id}
                  personId={person.id}
                  test={test}
                  trend={trends[test.latest.id]}
                  chosen={test.test.id === testId}
                />
              ))}
            </RowGroup>
          ))}
        </>
      }
    />
  );
}

function TestRow({
  personId,
  test: { test: row, latest },
  trend,
  chosen,
}: {
  personId: string;
  test: LabTest;
  trend: readonly ResultRow[] | undefined;
  chosen: boolean;
}) {
  if (
    isBad(row) ||
    row.kind !== "test" ||
    isBad(latest) ||
    latest.kind !== "result"
  ) {
    return <BadRow />;
  }
  return (
    <ListRow
      to={{
        to: "/people/$personId/tests/$testId",
        params: { personId, testId: row.id },
      }}
      chosen={chosen}
      title={row.name}
      sub={latest.measured ? shortDate(latest.measured.date) : "No date"}
      tag={latest.flag}
      chart={
        trend && (
          <MiniChart points={pointsOf(lineOf(trend))} width={60} height={26} />
        )
      }
      value={
        <>
          {latest.value} <Unit>{latest.unit}</Unit>
        </>
      }
      onAsk={() => {
        askRufi(personId, [chipOf(row)]);
      }}
    />
  );
}

/** A test open beside the list. */
function TestItem({
  personId,
  testId,
  opened,
}: {
  personId: string;
  testId: string;
  opened: string | undefined;
}) {
  const page = useTestPage(personId, testId);
  if (page.data === undefined) {
    return page.error ? (
      <Problem error={page.error} retry={() => void page.refetch()} />
    ) : null;
  }
  const { test, values, line } = page.data;
  if (isBad(test) || test.kind !== "test") {
    return <p className="text-muted italic">Can't show this test.</p>;
  }
  // A body measurement is on Vitals, with the readings from home.
  if (test.category === "measurement") {
    return (
      <Navigate
        to="/people/$personId/record/$kind"
        params={{ personId, kind: "measurement" }}
        search={{ open: opened ?? testId }}
        replace
      />
    );
  }
  const latest = firstResult(values.map(({ row }) => row));
  const range = rangeOf(
    values.map(({ row }) => row),
    test.unit,
  );
  // The chart is in the test's unit; the latest may be printed in another.
  const converted = latest && inTestUnit(latest, test.unit);
  return (
    <>
      <ItemHead
        title={test.name}
        onAsk={() => {
          askRufi(personId, [chipOf(test)]);
        }}
      >
        {test.section ?? NO_SECTION}
      </ItemHead>
      {latest && (
        <p className="mt-3 mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <strong className="text-[2.25rem] leading-10 font-bold tracking-tight tabular-nums">
            {latest.value}
          </strong>
          <Unit>{latest.unit}</Unit>
          {latest.flag !== undefined && <Tag>{latest.flag}</Tag>}
          <span className="text-sm text-muted">
            {converted !== undefined && `= ${converted} · `}
            {dated(latest.measured) ?? "No date"}
          </span>
        </p>
      )}
      <ChartKey
        range={range}
        {...(converted !== undefined && { unit: test.unit })}
      />
      {line.length > 1 && (
        <Chart
          title={lineTitle(test)}
          points={pointsOf(line)}
          {...(range && { range })}
        />
      )}
      <Values
        personId={personId}
        values={values}
        unit={test.unit}
        opened={opened}
      />
      <ItemEnds personId={personId} kind="test" id={test.id} />
    </>
  );
}

/** A test's values, newest first, each with where it came from. */
export function Values({
  personId,
  values,
  unit,
  opened,
  title = valuesWord(values.length),
}: {
  personId: string;
  values: readonly TestValue[];
  /** The test's unit. */
  unit: string | undefined;
  /** The value a link asked for. */
  opened: string | undefined;
  title?: string;
}) {
  useEffect(() => {
    if (opened === undefined) return;
    document
      .getElementById(`value-${opened}`)
      ?.scrollIntoView({ block: "center" });
  }, [opened]);
  return (
    <Part title={title}>
      {values.length === 0 ? (
        <EmptyState>No values in your health record now.</EmptyState>
      ) : (
        <ul className="border-b border-line/70">
          {values.map((value) => (
            <ValueLine
              key={value.row.id}
              personId={personId}
              value={value}
              unit={unit}
              marked={value.row.id === opened}
            />
          ))}
        </ul>
      )}
    </Part>
  );
}

/**
 * Its numbers in the test's unit, when either differs from the printed
 * ones, with its stored comparator: "1.1 mg/dL" for "97 µmol/L", "<0.5
 * mg/dL" for "<45 µmol/L".
 */
function inTestUnit(row: ResultRow, unit: string | undefined) {
  if (row.test_number === undefined) return undefined;
  if (
    row.test_number === row.number &&
    row.test_second_number === row.second_number
  ) {
    return undefined;
  }
  const numbers =
    row.test_second_number === undefined
      ? String(row.test_number)
      : `${String(row.test_number)}/${String(row.test_second_number)}`;
  return join(`${row.comparator ?? ""}${numbers}`, unit);
}

function ValueLine({
  personId,
  value: { row, report },
  unit,
  marked,
}: {
  personId: string;
  value: TestValue;
  unit: string | undefined;
  marked: boolean;
}) {
  if (isBad(row) || row.kind !== "result") return <BadRow />;
  const converted = inTestUnit(row, unit);
  const printed = join(row.value, row.unit === unit ? undefined : row.unit);
  const notes = [
    row.replaces !== undefined && "Corrected by the lab",
    row.context,
    !onTheLine(row) && "Not drawn",
  ].filter(Boolean);
  return (
    <li
      id={`value-${row.id}`}
      className={`border-t border-line/70 py-1.5 ${marked ? "-mx-2 rounded-md bg-accent-soft px-2" : ""}`}
    >
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="w-36 shrink-0 text-sm font-semibold tabular-nums">
          {printed}
          {converted !== undefined && (
            <span className="block text-xs font-normal text-muted">
              = {converted}
            </span>
          )}
        </span>
        <span className="flex w-14 shrink-0">
          {row.flag !== undefined && <Tag>{row.flag}</Tag>}
        </span>
        <span className="w-28 shrink-0 text-muted tabular-nums">
          {dated(row.measured) ?? "No date"}
        </span>
        <span className="min-w-0 flex-1 text-muted">{notes.join(" · ")}</span>
        <ValueSource
          personId={personId}
          id={row.id}
          document={row.document}
          issuer={report?.issuer}
        />
      </div>
      {row.replaces !== undefined && (
        <Amended personId={personId} row={row} replaced={row.replaces} />
      )}
    </li>
  );
}

/** Where a value came from: the report's page, or the message it was said in. */
function ValueSource({
  personId,
  id,
  document,
  issuer,
}: {
  personId: string;
  id: string;
  document: string | undefined;
  issuer: string | undefined;
}) {
  const detail = useRecordDetail(personId, "result", id).data;
  // Its report before the message that asked for the save.
  const source =
    detail?.sources.find((each) => each.type === "document") ??
    detail?.sources[0];
  if (source) return <SourceChip personId={personId} source={source} />;
  return document === undefined ? (
    <span className="h-[26px]" />
  ) : (
    <DocumentChip
      personId={personId}
      documentId={document}
      {...(issuer !== undefined && { file: issuer })}
    />
  );
}

/** What the lab first printed, and the report it was on. */
function Amended({
  personId,
  row,
  replaced,
}: {
  personId: string;
  row: ResultRow;
  replaced: string;
}) {
  const before = useRecordDetail(personId, "result", replaced).data;
  if (!before || isBad(before.row) || before.row.kind !== "result") return null;
  const report = before.sources.find((source) => source.type === "document");
  return (
    <p className="mt-1.5 mb-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg bg-hover px-3 py-2 text-muted">
      <History size={15} aria-hidden className="shrink-0 text-ink" />
      <span className="flex-1">
        First printed as <s>{before.row.value}</s>, corrected to{" "}
        <b className="font-semibold text-ink">{row.value}</b>
      </span>
      {report && <SourceChip personId={personId} source={report} />}
    </p>
  );
}
