// Settings → Data → Device data (docs/help/device-data.md): each device
// source with what Rufi has from it, explicit clear, and how long values are
// kept. Shown only when a device source exists. A shorter time or a clear asks
// before deleting.
import type { DeviceSource } from "@rufi/contracts/devices";
import { KeepPreview, type KeepValues } from "@rufi/contracts/devices";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Trash2, X } from "lucide-react";
import { read, request } from "./api.ts";
import { printedDate, printedDay, printedTime } from "./dates.ts";
import { queries, saveSettings, useDevices, useSettings } from "./reads.ts";
import { Button, Section } from "./ui.tsx";

const SYSTEMS = { apple_health: "Apple Health" } as const;

const KEEPS: readonly { value: KeepValues; label: string }[] = [
  { value: "30d", label: "30 days" },
  { value: "12m", label: "12 months" },
  { value: "forever", label: "Forever" },
];
const LENGTH: Record<KeepValues, number> = { "30d": 0, "12m": 1, forever: 2 };

const counted = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

const printedAllowedFrom = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? printedDate(value) : printedDay(value);

function SourceLine({
  source,
  clearing,
  onClear,
}: {
  source: DeviceSource;
  clearing: boolean;
  onClear: (done: () => void) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const system = SYSTEMS[source.system];
  const total = source.summaries + source.readings + source.workouts;
  const parts = [
    `${system} on ${source.name}`,
    source.person.name,
    counted(total, "item", "items"),
    ...(source.lastSyncAt === null
      ? []
      : [`synced ${printedTime(source.lastSyncAt).replace(/^at /, "")}`]),
  ];
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <p>{parts.join(" · ")}</p>
        {total > 0 && !confirming && (
          <Button
            icon={Trash2}
            disabled={clearing}
            onClick={() => {
              setConfirming(true);
            }}
          >
            Clear
          </Button>
        )}
      </div>
      {source.guardedMetrics.length > 0 && (
        <p className="text-muted">
          {system} returned no data for some metrics; kept what Rufi has.
        </p>
      )}
      {source.allowedFrom !== null && (
        <p className="text-muted">
          {system} limits some history to{" "}
          {printedAllowedFrom(source.allowedFrom)} onward.
        </p>
      )}
      {confirming && (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-page p-3">
          <p>
            This clears all {counted(total, "item", "items")} synced from{" "}
            {source.name} for {source.person.name}. Your iPhone can sync again
            later.
          </p>
          <div className="flex gap-2">
            <Button
              icon={X}
              disabled={clearing}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Cancel
            </Button>
            <Button
              look="delete"
              icon={Trash2}
              busy={clearing && "Clearing…"}
              onClick={() => {
                onClear(() => {
                  setConfirming(false);
                });
              }}
            >
              Clear
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function DeviceDataSection() {
  const devices = useDevices();
  const settings = useSettings();
  // A shorter time, waiting for the confirm, with what it deletes.
  const [asked, setAsked] = useState<{ keep: KeepValues } & KeepPreview>();
  const save = useMutation({
    mutationFn: (keep: KeepValues) => saveSettings({ deviceKeepValues: keep }),
    onSuccess: () => {
      setAsked(undefined);
      void queries.invalidateQueries({ queryKey: ["devices"] });
    },
  });
  const preview = useMutation({
    mutationFn: (keep: KeepValues) =>
      read(KeepPreview, "GET", `/api/devices/preview?keep=${keep}`),
    onSuccess: (found, keep) => {
      if (found.values === 0) save.mutate(keep);
      else setAsked({ keep, ...found });
    },
  });
  const clear = useMutation({
    mutationFn: (sourceId: string) =>
      request(
        "DELETE",
        `/api/devices/sources/${encodeURIComponent(sourceId)}/data`,
      ),
    onSuccess: () => {
      void queries.invalidateQueries({ queryKey: ["devices"] });
    },
  });
  const sources = devices.data?.sources ?? [];
  const kept = settings.data?.deviceKeepValues;
  if (sources.length === 0 || kept === undefined) return null;
  // What was just picked shows at once, while its preview or save runs.
  const shown =
    (preview.isPending ? preview.variables : undefined) ??
    asked?.keep ??
    (save.isPending ? save.variables : undefined) ??
    kept;
  const busy = save.isPending || preview.isPending;
  const choose = (keep: KeepValues) => {
    // Not disabled while busy: the choice keeps the keyboard's focus.
    if (busy) return;
    if (keep === kept) {
      setAsked(undefined);
      return;
    }
    if (LENGTH[keep] > LENGTH[kept]) save.mutate(keep);
    else preview.mutate(keep);
  };
  return (
    <Section title="Device data">
      <div className="flex flex-col gap-3">
        {devices.data?.cleaning === true && (
          <p role="status" className="text-muted">
            Deleting values older than you keep…
          </p>
        )}
        <ul className="flex flex-col gap-2">
          {sources.map((source) => (
            <SourceLine
              key={source.id}
              source={source}
              clearing={clear.isPending && clear.variables === source.id}
              onClear={(done) => {
                clear.mutate(source.id, { onSuccess: done });
              }}
            />
          ))}
        </ul>
        <div className="flex items-center gap-3">
          <span id="keep-values" className="font-medium">
            Keep values
          </span>
          <div
            role="radiogroup"
            aria-labelledby="keep-values"
            className="inline-flex rounded-lg border border-line bg-side p-0.5"
          >
            {KEEPS.map((choice) => (
              <label
                key={choice.value}
                className="relative rounded-md px-3 py-0.5 text-muted has-checked:bg-surface has-checked:text-ink has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-accent"
              >
                <input
                  type="radio"
                  name="keep-values"
                  value={choice.value}
                  checked={shown === choice.value}
                  onChange={() => {
                    choose(choice.value);
                  }}
                  className="absolute inset-0 m-0 cursor-pointer opacity-0"
                />
                {choice.label}
              </label>
            ))}
          </div>
        </div>
        {asked && asked.before !== null ? (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-page p-3">
            <p>
              This deletes {counted(asked.values, "value", "values")} measured
              before {printedDay(asked.before)}, for everyone in this data
              folder. Some may still be in older backups.
            </p>
            <div className="flex gap-2">
              <Button
                icon={X}
                disabled={save.isPending}
                onClick={() => {
                  setAsked(undefined);
                }}
              >
                Cancel
              </Button>
              <Button
                look="delete"
                icon={Trash2}
                busy={save.isPending && "Deleting…"}
                onClick={() => {
                  save.mutate(asked.keep);
                }}
              >
                Delete
              </Button>
            </div>
            <p className="text-muted">
              Nothing changes until you confirm; then Rufi deletes them at once.
              A longer time saves at once, but what was deleted doesn't come
              back.
            </p>
          </div>
        ) : (
          <p className="text-muted">
            For everyone in this data folder. Older backups may still hold what
            was deleted until Rufi prunes them.
          </p>
        )}
        {(save.error ?? preview.error ?? clear.error) && (
          <p role="alert" className="text-muted">
            {(save.error ?? preview.error ?? clear.error)?.message}
          </p>
        )}
      </div>
    </Section>
  );
}
