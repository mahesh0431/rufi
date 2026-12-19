import type { HomeBlock, HomeLayoutProposal } from "@rufi/contracts/home";
import { useHome } from "./reads.ts";
import { buttonLook } from "./ui.tsx";

export const blockKey = (block: HomeBlock) =>
  block.kind === "signal" ? block.metric : block.kind;
const names: Record<ReturnType<typeof blockKey>, string> = {
  doses: "Today's doses",
  needs: "Needs you",
  upcoming: "Coming up",
  recent: "Recent saves",
  sleep: "Main sleep",
  steps: "Steps",
  resting_heart_rate: "Resting HR",
  active_energy: "Active energy",
  heart_rate: "Heart rate",
  walking_heart_rate_average: "Walking heart rate",
  hrv_sdnn: "Heart rate variability",
  spo2: "Blood oxygen",
  respiratory_rate: "Respiratory rate",
  vo2_max: "VO₂ max",
  wrist_temperature: "Wrist temperature",
  distance_walking_running: "Walking + running distance",
  exercise_minutes: "Exercise minutes",
  flights_climbed: "Flights climbed",
  blood_pressure: "Blood pressure",
  weight: "Weight",
  body_fat: "Body fat",
  blood_glucose: "Blood glucose",
  afib_burden: "AFib burden",
  high_heart_rate_alert: "High heart rate alert",
  low_heart_rate_alert: "Low heart rate alert",
  irregular_rhythm_alert: "Irregular rhythm alert",
  hypertension_alert: "Hypertension alert",
  ecg: "ECG",
};
export const blockName = (block: HomeBlock) => names[blockKey(block)];
export const compact = (block: HomeBlock) =>
  block.kind === "signal" && block.size !== "wide";

const badge =
  "rounded-full bg-side px-2 py-0.5 text-[0.6875rem] font-medium text-muted";
export function FocusPreview({
  personId,
  proposal,
}: {
  personId: string;
  proposal: HomeLayoutProposal;
}) {
  const { home, edit, conflict } = useHome(personId);
  const { state, layout, diffSummary: diff, id, appliedRevision } = proposal;
  const stale =
    state === "pending" &&
    (conflict ||
      (home.data !== undefined &&
        home.data.revision !== proposal.baseRevision));
  const changes = [
    ["Added", diff.added],
    ["Removed", diff.removed],
    ["Moved", diff.moved],
    ["Resized", diff.resized],
    ["Visibility", diff.visibilityChanged],
  ] as const;
  return (
    <section
      data-entry={id}
      aria-label="Focus layout preview"
      className="rounded-2xl border border-line bg-surface px-4 py-3"
    >
      <h3 className="font-semibold">Focus layout preview</h3>
      <ol className="my-2 divide-y divide-line">
        {[...layout.blocks, ...diff.removed].map((block) => (
          <li
            key={blockKey(block)}
            className="flex flex-wrap items-center gap-1.5 py-2"
          >
            <span className="mr-auto">{blockName(block)}</span>
            {block.kind === "signal" && block.when === "available" && (
              <span className={badge}>If available</span>
            )}
            {block.kind === "signal" && (
              <span className={badge}>
                {compact(block) ? "Compact" : "Wide"}
              </span>
            )}
            {changes.map(
              ([title, items]) =>
                items.some((item) => blockKey(item) === blockKey(block)) && (
                  <span
                    key={title}
                    className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.6875rem] font-semibold text-accent-ink"
                  >
                    {title}
                  </span>
                ),
            )}
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-2" role="status">
        {stale ? (
          "Focus changed — ask Rufi again"
        ) : state === "pending" ? (
          <>
            <button
              className={buttonLook({ look: "main" })}
              disabled={edit.isPending}
              onClick={() => {
                edit.mutate({ proposal: id, action: "apply" });
              }}
            >
              Apply
            </button>
            <button
              className={buttonLook({ look: "quiet" })}
              disabled={edit.isPending}
              onClick={() => {
                edit.mutate({ proposal: id, action: "cancel" });
              }}
            >
              Cancel
            </button>
          </>
        ) : state === "applied" ? (
          <>
            <span className={badge}>Applied</span>
            {conflict && (
              <span className="text-muted">Focus updated elsewhere</span>
            )}
            {home.data?.canUndo && appliedRevision === home.data.revision && (
              <button
                className={buttonLook({ look: "quiet" })}
                disabled={edit.isPending}
                onClick={() => {
                  edit.mutate({ targetRevision: appliedRevision });
                }}
              >
                Undo
              </button>
            )}
          </>
        ) : state === "cancelled" ? (
          "Cancelled"
        ) : (
          "Superseded"
        )}
        {edit.error && !conflict && "Couldn’t update Focus"}
      </div>
    </section>
  );
}
