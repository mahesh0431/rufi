// Apple Health-style Browse page: instant person-scoped search across records
// and documents plus a calm 3-column category card grid with live counts.
import type { Person } from "@rufi/contracts";
import type { PageKind, Tile } from "@rufi/contracts/record";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  CalendarClock,
  FileText,
  FlaskConical,
  HeartPulse,
  Pill,
  Ruler,
  Search,
  ShieldAlert,
  Stethoscope,
  Syringe,
  X,
} from "lucide-react";
import { useState } from "react";
import { printedDate } from "./dates.ts";
import { useDocuments, useOverview, useSearch, useToday } from "./reads.ts";
import { SearchResultRow, useDebouncedValue } from "./search.tsx";
import { ICON, type Icon, IconButton, Problem } from "./ui.tsx";

interface CategoryCard {
  id: string;
  title: string;
  subtitle: string;
  count: number;
  dot: string;
  icon: Icon;
  to:
    | {
        to: "/people/$personId/record/$kind";
        params: { personId: string; kind: PageKind };
      }
    | { to: "/people/$personId/documents"; params: { personId: string } }
    | { to: "/people/$personId/follow-ups"; params: { personId: string } };
}

const plural = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

function subtitleForTile(
  tile: Tile | undefined,
  fallbackEmpty: string,
): string {
  if (!tile) return fallbackEmpty;
  if (tile.noneKnown !== undefined) {
    return tile.noneKnown === ""
      ? "None known"
      : `None known · ${printedDate(tile.noneKnown)}`;
  }
  if (tile.count === 0) return fallbackEmpty;
  const latest = tile.latest;
  switch (tile.kind) {
    case "lab_result":
      return [
        plural(tile.count, "result", "results"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
    case "medicine_use": {
      const active = tile.now ?? 0;
      return active > 0
        ? `${String(active)} active`
        : `${String(tile.count)} in history`;
    }
    case "condition":
      return tile.now
        ? `${String(tile.now)} ongoing`
        : plural(tile.count, "recorded", "recorded");
    case "allergy":
      return tile.now
        ? `${String(tile.now)} active`
        : plural(tile.count, "recorded", "recorded");
    case "visit":
      return [
        plural(tile.count, "visit", "visits"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
    case "measurement":
      return latest
        ? [latest.label, latest.date && printedDate(latest.date)]
            .filter(Boolean)
            .join(" · ")
        : plural(tile.count, "reading", "readings");
    case "symptom":
    case "care_event":
      return [
        plural(tile.count, "entry", "entries"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
  }
}

export function BrowsePage({ person }: { person: Person }) {
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query, 120);
  const overview = useOverview(person.id);
  const documents = useDocuments(person.id);
  const today = useToday(person.id);
  const search = useSearch(person.id, debounced);
  const navigate = useNavigate();

  const tiles = overview.data?.tiles ?? [];
  const tileOf = (kind: PageKind) => tiles.find((t) => t.kind === kind);
  const docCount = documents.data?.length ?? 0;
  const openFollowUps = overview.data?.openFollowUps ?? 0;

  const doses = today.data?.doses ?? [];
  const takenToday = doses.filter((d) => d.logged?.state === "taken").length;
  const medTile = tileOf("medicine_use");
  const medSub = [
    subtitleForTile(medTile, "No medicines yet"),
    doses.length > 0 && `${String(takenToday)}/${String(doses.length)} today`,
  ]
    .filter(Boolean)
    .join(" · ");

  const categories: CategoryCard[] = [
    {
      id: "lab_result",
      title: "Lab results",
      subtitle: subtitleForTile(tileOf("lab_result"), "No lab results yet"),
      count: tileOf("lab_result")?.count ?? 0,
      dot: "bg-chart-2",
      icon: FlaskConical,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "lab_result" },
      },
    },
    {
      id: "medicine_use",
      title: "Medicines",
      subtitle: medSub,
      count: medTile?.count ?? 0,
      dot: "bg-chart-4",
      icon: Pill,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "medicine_use" },
      },
    },
    {
      id: "documents",
      title: "Documents",
      subtitle:
        docCount > 0
          ? plural(docCount, "document", "documents")
          : "No documents yet",
      count: docCount,
      dot: "bg-chart-1",
      icon: FileText,
      to: {
        to: "/people/$personId/documents",
        params: { personId: person.id },
      },
    },
    {
      id: "visit",
      title: "Visits",
      subtitle: subtitleForTile(tileOf("visit"), "No visits yet"),
      count: tileOf("visit")?.count ?? 0,
      dot: "bg-chart-5",
      icon: Stethoscope,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "visit" },
      },
    },
    {
      id: "condition",
      title: "Conditions",
      subtitle: subtitleForTile(tileOf("condition"), "No conditions recorded"),
      count: tileOf("condition")?.count ?? 0,
      dot: "bg-chart-3",
      icon: HeartPulse,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "condition" },
      },
    },
    {
      id: "allergy",
      title: "Allergies",
      subtitle: subtitleForTile(tileOf("allergy"), "No allergies recorded"),
      count: tileOf("allergy")?.count ?? 0,
      dot: "bg-chart-6",
      icon: ShieldAlert,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "allergy" },
      },
    },
    {
      id: "symptom",
      title: "Symptoms",
      subtitle: subtitleForTile(tileOf("symptom"), "No symptoms recorded"),
      count: tileOf("symptom")?.count ?? 0,
      dot: "bg-chart-3",
      icon: Activity,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "symptom" },
      },
    },
    {
      id: "measurement",
      title: "Measurements",
      subtitle: subtitleForTile(tileOf("measurement"), "No measurements yet"),
      count: tileOf("measurement")?.count ?? 0,
      dot: "bg-chart-1",
      icon: Ruler,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "measurement" },
      },
    },
    {
      id: "care_event",
      title: "Care events",
      subtitle: subtitleForTile(tileOf("care_event"), "No care events yet"),
      count: tileOf("care_event")?.count ?? 0,
      dot: "bg-chart-5",
      icon: Syringe,
      to: {
        to: "/people/$personId/record/$kind",
        params: { personId: person.id, kind: "care_event" },
      },
    },
    {
      id: "follow-ups",
      title: "Follow-ups",
      subtitle:
        openFollowUps > 0
          ? `${String(openFollowUps)} open`
          : "No open follow-ups",
      count: openFollowUps,
      dot: "bg-chart-2",
      icon: CalendarClock,
      to: {
        to: "/people/$personId/follow-ups",
        params: { personId: person.id },
      },
    },
  ];

  const hasQuery = query.trim().length > 0;
  const results = search.data?.items ?? [];

  return (
    <div className="@container mx-auto max-w-[880px] px-6 pt-6 pb-10">
      <div className="mb-4">
        <h1 className="text-[1.375rem] font-bold tracking-[-0.02em]">Browse</h1>
        <p className="mt-0.5 text-xs text-muted">
          Search across records, labs, and documents
        </p>
      </div>

      <div className="mb-5 flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 focus-within:border-accent/60">
        <Search size={ICON} className="shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="Search labs, medicines, visits, documents…"
          aria-label="Search health records"
          className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-ink outline-none placeholder:text-muted"
        />
        {hasQuery ? (
          <IconButton
            label="Clear search"
            icon={X}
            onClick={() => {
              setQuery("");
            }}
          />
        ) : (
          <kbd className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
            ⌘K
          </kbd>
        )}
      </div>

      {hasQuery ? (
        <section aria-label="Search results" className="mb-6">
          {search.isPending ? (
            <p className="py-6 text-center text-xs text-muted">Searching…</p>
          ) : search.error ? (
            <Problem error={search.error} retry={() => void search.refetch()} />
          ) : results.length === 0 ? (
            <p className="rounded-xl border border-line bg-surface px-4 py-8 text-center text-xs text-muted">
              No matches for “{debounced}”
            </p>
          ) : (
            <ul className="rounded-xl border border-line bg-surface p-1.5">
              {results.map((item) => (
                <li key={`${item.kind}:${item.id}`}>
                  <SearchResultRow
                    item={item}
                    onSelect={() => {
                      void navigate({ href: item.path });
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <>
          {overview.error && (
            <div className="mb-4">
              <Problem
                error={overview.error}
                retry={() => void overview.refetch()}
              />
            </div>
          )}
          <section aria-label="Health categories">
            <ul className="grid grid-cols-1 gap-2.5 @[460px]:grid-cols-2 @[680px]:grid-cols-3">
              {categories.map((cat) => {
                const CategoryIcon = cat.icon;
                return (
                  <li key={cat.id}>
                    <Link
                      {...cat.to}
                      className="flex h-full flex-col gap-1.5 rounded-xl border border-line bg-surface px-3.5 py-3 transition-colors hover:bg-side"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          aria-hidden
                          className={`size-2 shrink-0 rounded-[3px] ${cat.dot}`}
                        />
                        <CategoryIcon
                          size={15}
                          className="shrink-0 text-muted"
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate font-semibold text-ink">
                          {cat.title}
                        </span>
                        {cat.count > 0 && (
                          <span className="text-xs font-medium text-muted tabular-nums">
                            {cat.count}
                          </span>
                        )}
                      </span>
                      <span className="truncate text-xs text-muted">
                        {cat.subtitle}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
