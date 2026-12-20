import { Dialog } from "@base-ui/react/dialog";
import { useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import type { DecodedDeviceOverview } from "../reads.ts";
import { SettingsLink } from "../settings-link.tsx";
import { formatSystemLabel, signalCatalogFor } from "../signal-catalog.ts";
import { buttonLook, IconButton } from "../ui.tsx";
import { plural, formatInstantShort } from "./format.ts";

/** Accessible Sources directory drawer listing every synced connection & producer. */
export function SourcesDialog({
  personId,
  overview,
  open,
  onOpenChange,
}: {
  personId: string;
  overview: DecodedDeviceOverview | undefined;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const navigate = useNavigate();
  const sources = overview?.sources ?? [];

  const openFilteredMetric = (
    metricKey: string,
    filter: { source?: string; producer?: string },
  ) => {
    onOpenChange(false);
    void navigate({
      to: "/people/$personId/signals/$metric",
      params: { personId, metric: metricKey },
      search: filter,
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          data-over-chat
          className="fixed inset-0 z-40 bg-ink/20 backdrop-blur-[4px]"
        />
        <Dialog.Popup
          data-over-chat
          className="fixed top-0 right-0 z-50 flex h-full w-[min(92vw,440px)] flex-col border-l border-line bg-page shadow-menu outline-none"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
            <div>
              <Dialog.Title className="text-[0.9375rem] font-bold text-ink">
                Sources
              </Dialog.Title>
              <p className="text-xs text-muted">
                Connected devices and apps contributing to Signals
              </p>
            </div>
            <IconButton
              label="Close sources"
              icon={X}
              onClick={() => {
                onOpenChange(false);
              }}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {sources.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface px-4 py-5 text-xs text-muted">
                <p className="font-semibold text-ink">No synced sources yet</p>
                <p className="mt-1">
                  Pair a device in Settings to sync health metrics and workouts
                  into Signals.
                </p>
              </div>
            ) : (
              <ul className="flex flex-col gap-3">
                {sources.map((src) => (
                  <li
                    key={src.id}
                    className="rounded-xl border border-line bg-surface p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-[0.875rem] font-bold text-ink">
                          {src.name}
                        </h3>
                        <p className="text-xs text-muted">
                          {formatSystemLabel(src.system)}
                          {src.reportingZone ? ` · ${src.reportingZone}` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-md bg-side px-2 py-0.5 text-[0.6875rem] font-medium text-muted tabular-nums">
                        {plural(src.metrics.length, "signal", "signals")}
                      </span>
                    </div>

                    <dl className="mt-2.5 grid grid-cols-2 gap-2 rounded-lg bg-side/60 px-2.5 py-2 text-[0.71875rem]">
                      <div>
                        <dt className="text-muted">Last sync</dt>
                        <dd className="font-medium text-ink">
                          {formatInstantShort(src.lastSyncAt)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted">Latest data</dt>
                        <dd className="font-medium text-ink">
                          {src.latestReadingAt
                            ? formatInstantShort(src.latestReadingAt)
                            : "—"}
                        </dd>
                      </div>
                    </dl>

                    {src.metrics.length > 0 && (
                      <div className="mt-3">
                        <p className="mb-1.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                          Signals from this connection
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {src.metrics.map((mKey) => {
                            const entry = signalCatalogFor(mKey);
                            return (
                              <button
                                key={mKey}
                                type="button"
                                onClick={() => {
                                  openFilteredMetric(mKey, { source: src.id });
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-line bg-page px-2 py-0.5 text-[0.71875rem] font-medium text-ink transition-colors hover:bg-side"
                              >
                                <span
                                  aria-hidden
                                  className={`size-1.5 rounded-full ${entry?.dotClass ?? "bg-accent"}`}
                                />
                                {entry?.shortLabel ?? mKey}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {src.producers.length > 0 && (
                      <div className="mt-3 border-t border-line pt-2.5">
                        <p className="mb-1.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                          Devices & apps recorded
                        </p>
                        <ul className="flex flex-col gap-2">
                          {Array.from(
                            Map.groupBy(src.producers, (prod) => prod.name),
                            ([name, producers]) => (
                              <li
                                key={name}
                                className="rounded-lg border border-line/70 bg-page px-2.5 py-2"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="truncate text-xs font-semibold text-ink">
                                    {name}
                                  </span>
                                </div>
                                {producers.map((prod) => (
                                  <div key={prod.id}>
                                    {prod.latestAt && (
                                      <span className="shrink-0 text-[0.6875rem] text-muted">
                                        {formatInstantShort(prod.latestAt)}
                                      </span>
                                    )}
                                    {prod.metrics.length > 0 && (
                                      <div className="mt-1.5 flex flex-wrap gap-1">
                                        {prod.metrics.map((mKey) => {
                                          const entry = signalCatalogFor(mKey);
                                          return (
                                            <button
                                              key={mKey}
                                              type="button"
                                              onClick={() => {
                                                openFilteredMetric(mKey, {
                                                  source: src.id,
                                                  producer: prod.id,
                                                });
                                              }}
                                              className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-accent-ink hover:underline"
                                            >
                                              {entry?.shortLabel ?? mKey}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </li>
                            ),
                          )}
                        </ul>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-line bg-surface px-4 py-3">
            <span className="text-xs text-muted">
              Manage sync & retention in Settings
            </span>
            <span
              onClickCapture={() => {
                onOpenChange(false);
              }}
            >
              <SettingsLink
                group="iphone"
                className={buttonLook({ look: "plain" })}
              >
                Sync settings
              </SettingsLink>
            </span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
