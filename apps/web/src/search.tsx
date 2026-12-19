// Fast keyboard-navigable ⌘K search dialog backed by GET /api/people/:personId/search
// plus local catalog matches for Health Record destinations, Visit briefs, and Signals.
// Also exports shared search-result presentation helpers used by My Health.
import { Dialog } from "@base-ui/react/dialog";
import type { SearchItem, SearchKind } from "@rufi/contracts/record";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearch } from "./reads.ts";
import { ICON, IconButton } from "./ui.tsx";

const SEARCH_KIND_LABELS: Record<SearchKind, string> = {
  medicine_use: "Medicine",
  test: "Lab test",
  lab_result: "Lab result",
  measurement: "Vital",
  condition: "Condition",
  allergy: "Allergy",
  visit: "Visit",
  symptom: "Symptom",
  care_event: "Care event",
  follow_up: "Follow-up",
  document: "Document",
};

const SEARCH_KIND_DOT: Record<SearchKind, string> = {
  medicine_use: "bg-chart-4",
  test: "bg-chart-2",
  lab_result: "bg-chart-2",
  measurement: "bg-chart-1",
  condition: "bg-chart-3",
  allergy: "bg-chart-6",
  visit: "bg-chart-5",
  symptom: "bg-chart-3",
  care_event: "bg-chart-5",
  follow_up: "bg-chart-2",
  document: "bg-chart-1",
};

/** Debounces a search string so rapid typing doesn't spam requests. */
export function useDebouncedValue(value: string, delayMs = 120): string {
  const [debounced, setDebounced] = useState(value);
  const trimmed = value.trim();
  useEffect(() => {
    if (trimmed === "") return;
    const timer = setTimeout(() => {
      setDebounced(trimmed);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [trimmed, delayMs]);
  return trimmed === "" ? "" : debounced;
}

export interface CatalogMatch {
  id: string;
  title: string;
  subtitle?: string;
  badge: string;
  path: string;
  dot: string;
  keywords: readonly string[];
}

function catalogEntriesFor(personId: string): CatalogMatch[] {
  const base = `/people/${encodeURIComponent(personId)}`;
  return [
    {
      id: "dest:focus",
      title: "Focus",
      subtitle: "Today's doses, needs, coming up, and pulse",
      badge: "Page",
      path: "/",
      dot: "bg-accent",
      keywords: ["today", "home", "focus", "dashboard"],
    },
    {
      id: "dest:rufi",
      title: "Rufi",
      subtitle: "Conversation with Rufi",
      badge: "Page",
      path: `${base}/chat`,
      dot: "bg-accent",
      keywords: ["rufi", "chat", "ask", "assistant"],
    },
    {
      id: "dest:my-health",
      title: "My Health",
      subtitle: "Health Record and Signals",
      badge: "Page",
      path: `${base}/health`,
      dot: "bg-accent",
      keywords: ["my health", "browse", "records", "health record"],
    },
    {
      id: "dest:signals",
      title: "Signals",
      subtitle: "Synced daily history and workouts",
      badge: "Signals",
      path: `${base}/signals`,
      dot: "bg-chart-1",
      keywords: ["signals", "apple health", "wearable", "watch", "trends"],
    },
    {
      id: "dest:briefs",
      title: "Visit briefs",
      subtitle: "Saved doctor visit summaries",
      badge: "Files",
      path: `${base}/briefs`,
      dot: "bg-chart-4",
      keywords: ["visit brief", "briefs", "summary", "doctor prep"],
    },
    {
      id: "dest:labs",
      title: "Labs",
      badge: "Health Record",
      path: `${base}/record/lab_result`,
      dot: "bg-chart-2",
      keywords: ["labs", "lab results", "blood test", "tests"],
    },
    {
      id: "dest:vitals",
      title: "Vitals",
      subtitle: "Saved record measurements",
      badge: "Health Record",
      path: `${base}/record/measurement`,
      dot: "bg-chart-1",
      keywords: [
        "vitals",
        "measurements",
        "blood pressure",
        "bp",
        "weight",
        "bmi",
      ],
    },
    {
      id: "dest:medicines",
      title: "Medicines",
      badge: "Health Record",
      path: `${base}/record/medicine_use`,
      dot: "bg-chart-4",
      keywords: ["medicines", "medications", "pills", "doses", "rx"],
    },
    {
      id: "dest:visits",
      title: "Visits",
      badge: "Health Record",
      path: `${base}/record/visit`,
      dot: "bg-chart-5",
      keywords: ["visits", "appointments", "doctor", "clinic"],
    },
    {
      id: "dest:follow-ups",
      title: "Follow-ups",
      badge: "Health Record",
      path: `${base}/follow-ups`,
      dot: "bg-chart-2",
      keywords: ["follow-ups", "followups", "reminders", "recheck"],
    },
    {
      id: "dest:conditions",
      title: "Conditions",
      badge: "Health Record",
      path: `${base}/record/condition`,
      dot: "bg-chart-3",
      keywords: ["conditions", "diagnoses", "diagnosis"],
    },
    {
      id: "dest:allergies",
      title: "Allergies",
      badge: "Health Record",
      path: `${base}/record/allergy`,
      dot: "bg-chart-6",
      keywords: ["allergies", "reaction", "intolerance"],
    },
    {
      id: "dest:symptoms",
      title: "Symptoms",
      badge: "Health Record",
      path: `${base}/record/symptom`,
      dot: "bg-chart-3",
      keywords: ["symptoms", "pain"],
    },
    {
      id: "dest:care-events",
      title: "Care events",
      badge: "Health Record",
      path: `${base}/record/care_event`,
      dot: "bg-chart-5",
      keywords: ["care events", "vaccines", "procedures", "surgery"],
    },
    {
      id: "dest:documents",
      title: "Documents",
      badge: "Files",
      path: `${base}/documents`,
      dot: "bg-chart-1",
      keywords: ["documents", "files", "pdf", "reports", "scans"],
    },
    // Synced signal metrics & common aliases
    {
      id: "sig:sleep",
      title: "Sleep",
      subtitle: "Main sleep and naps in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-1",
      keywords: ["sleep", "nap", "rem", "deep sleep"],
    },
    {
      id: "sig:steps",
      title: "Steps",
      subtitle: "Daily step totals in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-2",
      keywords: ["steps", "walking", "distance", "flights"],
    },
    {
      id: "sig:resting-hr",
      title: "Resting heart rate",
      subtitle: "Synced heart rate in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-3",
      keywords: ["resting hr", "heart rate", "rhr", "hrv", "pulse"],
    },
    {
      id: "sig:active-energy",
      title: "Active Energy",
      subtitle: "Calories burned and exercise in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-5",
      keywords: ["active energy", "calories", "kcal", "exercise"],
    },
    {
      id: "sig:workouts",
      title: "Workouts",
      subtitle: "Synced exercise sessions in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-4",
      keywords: ["workouts", "running", "cycling", "swimming", "training"],
    },
    {
      id: "sig:bp",
      title: "Blood pressure (Signals)",
      subtitle: "Synced device readings in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-3",
      keywords: ["blood pressure", "bp", "hypertension", "cuff"],
    },
    {
      id: "sig:ecg",
      title: "ECG & rhythm alerts",
      subtitle: "Heart rhythm events in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-3",
      keywords: ["ecg", "ekg", "afib", "irregular rhythm"],
    },
    {
      id: "sig:spo2",
      title: "Blood oxygen & breathing",
      subtitle: "SpO2 and respiratory rate in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-1",
      keywords: ["spo2", "blood oxygen", "respiratory rate", "wrist temp"],
    },
    {
      id: "sig:body",
      title: "Weight & glucose (Signals)",
      subtitle: "Synced body metrics in Signals",
      badge: "Signal",
      path: `${base}/signals`,
      dot: "bg-chart-2",
      keywords: ["weight", "body fat", "blood glucose", "vo2", "cardio"],
    },
  ];
}

export function catalogMatchesFor(
  personId: string,
  rawQuery: string,
): CatalogMatch[] {
  const needle = rawQuery.trim().toLowerCase();
  if (needle === "") return [];
  return catalogEntriesFor(personId)
    .filter(
      (entry) =>
        entry.title.toLowerCase().includes(needle) ||
        entry.keywords.some((kw) => kw.includes(needle)),
    )
    .slice(0, 6);
}

interface QuickJump {
  id: string;
  label: string;
  path: string;
  dot: string;
}

function quickJumpsFor(personId: string): QuickJump[] {
  const base = `/people/${encodeURIComponent(personId)}`;
  return [
    { id: "focus", label: "Focus", path: "/", dot: "bg-accent" },
    { id: "rufi", label: "Rufi", path: `${base}/chat`, dot: "bg-accent" },
    {
      id: "my-health",
      label: "My Health",
      path: `${base}/health`,
      dot: "bg-accent",
    },
    {
      id: "signals",
      label: "Signals",
      path: `${base}/signals`,
      dot: "bg-chart-1",
    },
    {
      id: "labs",
      label: "Labs",
      path: `${base}/record/lab_result`,
      dot: "bg-chart-2",
    },
    {
      id: "meds",
      label: "Medicines",
      path: `${base}/record/medicine_use`,
      dot: "bg-chart-4",
    },
    {
      id: "docs",
      label: "Documents",
      path: `${base}/documents`,
      dot: "bg-chart-1",
    },
    {
      id: "briefs",
      label: "Visit briefs",
      path: `${base}/briefs`,
      dot: "bg-chart-4",
    },
    {
      id: "follow-ups",
      label: "Follow-ups",
      path: `${base}/follow-ups`,
      dot: "bg-chart-2",
    },
    {
      id: "visits",
      label: "Visits",
      path: `${base}/record/visit`,
      dot: "bg-chart-5",
    },
  ];
}

export function CatalogResultRow({
  item,
  active,
  onSelect,
  onHover,
}: {
  item: CatalogMatch;
  active?: boolean;
  onSelect: () => void;
  onHover?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      onMouseEnter={onHover}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
        active ? "bg-accent-soft text-accent-ink" : "hover:bg-side"
      }`}
    >
      <span
        aria-hidden
        className={`size-2 shrink-0 rounded-full ${item.dot}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">
          {item.title}
        </span>
        {item.subtitle !== undefined && (
          <span className="block truncate text-xs text-muted">
            {item.subtitle}
          </span>
        )}
      </span>
      <span className="shrink-0 rounded-md bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
        {item.badge}
      </span>
    </button>
  );
}

export function SearchResultRow({
  item,
  active,
  onSelect,
  onHover,
}: {
  item: SearchItem;
  active?: boolean;
  onSelect: () => void;
  onHover?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      onMouseEnter={onHover}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
        active ? "bg-accent-soft text-accent-ink" : "hover:bg-side"
      }`}
    >
      <span
        aria-hidden
        className={`size-2 shrink-0 rounded-full ${SEARCH_KIND_DOT[item.kind]}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">
          {item.title}
        </span>
        {item.subtitle !== undefined && (
          <span className="block truncate text-xs text-muted">
            {item.subtitle}
          </span>
        )}
      </span>
      <span className="shrink-0 rounded-md bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
        {SEARCH_KIND_LABELS[item.kind]}
      </span>
    </button>
  );
}

export function SearchDialog({
  personId,
  open,
  onOpenChange,
}: {
  personId: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const navigate = useNavigate();

  const debounced = useDebouncedValue(query, 120);
  const search = useSearch(personId, debounced, open);
  const jumps = useMemo(() => quickJumpsFor(personId), [personId]);
  const hasQuery = query.trim().length > 0;
  const catalogHits = useMemo(
    () => (hasQuery ? catalogMatchesFor(personId, query) : []),
    [personId, query, hasQuery],
  );
  const searchItems = search.data?.items;
  const items = searchItems ?? [];

  const selectablePaths = useMemo(
    () =>
      hasQuery
        ? [
            ...catalogHits.map((c) => c.path),
            ...(searchItems ?? []).map((i) => i.path),
          ]
        : jumps.map((j) => j.path),
    [hasQuery, catalogHits, searchItems, jumps],
  );

  const visibleCount = selectablePaths.length;
  const activeIndex =
    visibleCount === 0 ? -1 : Math.min(index, visibleCount - 1);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [open]);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setQuery("");
      setIndex(0);
    }
    onOpenChange(next);
  };

  const go = (path: string) => {
    handleOpenChange(false);
    void navigate({ href: path });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (visibleCount > 0) setIndex((i) => (i + 1) % visibleCount);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (visibleCount > 0) {
        setIndex((i) => (i - 1 + visibleCount) % visibleCount);
      }
    } else if (
      event.key === "Enter" &&
      event.target === inputRef.current &&
      activeIndex >= 0
    ) {
      event.preventDefault();
      const picked = selectablePaths[activeIndex];
      if (picked !== undefined) go(picked);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          data-over-chat
          className="fixed inset-0 z-40 bg-ink/20 backdrop-blur-[4px]"
        />
        <Dialog.Popup
          data-over-chat
          aria-label="Search health record"
          onKeyDown={onKeyDown}
          className="fixed top-[16vh] left-1/2 z-50 flex max-h-[min(68vh,500px)] w-[min(92vw,540px)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-menu outline-none"
        >
          <Dialog.Title className="sr-only">Search health record</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-line px-3.5 py-2.5">
            <Search size={ICON} className="shrink-0 text-muted" aria-hidden />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setIndex(0);
              }}
              placeholder="Search labs, medicines, briefs, documents, or signals…"
              aria-label="Search health record"
              className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink outline-none placeholder:text-muted"
            />
            {query.length > 0 && (
              <IconButton
                label="Clear search"
                icon={X}
                onClick={() => {
                  setQuery("");
                  setIndex(0);
                  inputRef.current?.focus();
                }}
              />
            )}
            <kbd className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
              Esc
            </kbd>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {!hasQuery ? (
              <div>
                <p className="px-2.5 pt-1 pb-1.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                  Jump to
                </p>
                <ul className="flex flex-col gap-0.5">
                  {jumps.map((jump, idx) => (
                    <li key={jump.id}>
                      <button
                        type="button"
                        onClick={() => {
                          go(jump.path);
                        }}
                        onMouseEnter={() => {
                          setIndex(idx);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                          idx === activeIndex
                            ? "bg-accent-soft text-accent-ink"
                            : "hover:bg-side"
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`size-2 shrink-0 rounded-full ${jump.dot}`}
                        />
                        <span className="flex-1 font-medium text-ink">
                          {jump.label}
                        </span>
                        <ArrowRight
                          size={14}
                          className="text-muted"
                          aria-hidden
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {catalogHits.length > 0 && (
                  <div>
                    <p className="px-2.5 pt-1 pb-1 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                      Destinations & Signals
                    </p>
                    <ul className="flex flex-col gap-0.5">
                      {catalogHits.map((hit, idx) => (
                        <li key={hit.id}>
                          <CatalogResultRow
                            item={hit}
                            active={idx === activeIndex}
                            onSelect={() => {
                              go(hit.path);
                            }}
                            onHover={() => {
                              setIndex(idx);
                            }}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {search.isPending ? (
                  <p className="px-3 py-4 text-center text-xs text-muted">
                    Searching…
                  </p>
                ) : search.error ? (
                  <p
                    role="alert"
                    className="px-3 py-4 text-center text-xs text-muted"
                  >
                    {search.error.message}
                  </p>
                ) : items.length > 0 ? (
                  <div>
                    <p className="px-2.5 pt-1 pb-1 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                      Records & Files
                    </p>
                    <ul className="flex flex-col gap-0.5">
                      {items.map((item, idx) => {
                        const flatIdx = catalogHits.length + idx;
                        return (
                          <li key={`${item.kind}:${item.id}`}>
                            <SearchResultRow
                              item={item}
                              active={flatIdx === activeIndex}
                              onSelect={() => {
                                go(item.path);
                              }}
                              onHover={() => {
                                setIndex(flatIdx);
                              }}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : catalogHits.length === 0 ? (
                  <p className="px-3 py-6 text-center text-xs text-muted">
                    No matches for “{debounced}”
                  </p>
                ) : null}
              </div>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
