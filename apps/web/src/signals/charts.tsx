import type { DeviceBucket } from "@rufi/contracts/devices";
import { localClockTime, localUtcOffset } from "../signal-catalog.ts";
import { shiftDays } from "./format.ts";

/** Resolves UTC epoch ms for local midnight (`YYYY-MM-DDT00:00:00`) in an IANA zone. */
function localMidnightUtcMs(isoDate: string, zone: string): number | null {
  const [y = 0, m = 1, d = 1] = isoDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const wallUtc = Date.UTC(y, m - 1, d, 0, 0, 0);
    let guess = wallUtc;
    for (let i = 0; i < 3; i++) {
      const parts = fmt.formatToParts(new Date(guess));
      const num = (t: string) =>
        Number(parts.find((p) => p.type === t)?.value ?? 0);
      const localAsUtc = Date.UTC(
        num("year"),
        num("month") - 1,
        num("day"),
        num("hour") % 24,
        num("minute"),
        num("second"),
      );
      const diff = localAsUtc - wallUtc;
      if (diff === 0) break;
      guess -= diff;
    }
    return guess;
  } catch {
    return null;
  }
}

export function build15mDaySlots(
  isoDate: string,
  zone: string,
  items: readonly DeviceBucket[],
): { key: string; label: string; value: number | null }[] {
  const dayStart = localMidnightUtcMs(isoDate, zone);
  const dayEnd = localMidnightUtcMs(shiftDays(isoDate, 1), zone);
  const stepMs = 15 * 60_000;
  if (
    dayStart === null ||
    dayEnd === null ||
    dayEnd <= dayStart ||
    (dayEnd - dayStart) / stepMs > 110
  ) {
    return items.map((b) => ({
      key: b.startedAt,
      label: localClockTime(b.startedAt),
      value: b.sum ?? b.mean,
    }));
  }
  const slotCount = Math.round((dayEnd - dayStart) / stepMs);
  const bySlot = new Map<number, DeviceBucket>();
  for (const b of items) {
    const ms = Date.parse(b.startedAt);
    if (!Number.isFinite(ms)) continue;
    const idx = Math.round((ms - dayStart) / stepMs);
    if (idx >= 0 && idx < slotCount) bySlot.set(idx, b);
  }
  const timeFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  const seenLabels = new Set<string>();
  const slots: { key: string; label: string; value: number | null }[] = [];
  for (let i = 0; i < slotCount; i++) {
    const ms = dayStart + i * stepMs;
    const bucket = bySlot.get(i);
    const rawClock = bucket
      ? localClockTime(bucket.startedAt)
      : timeFmt.format(new Date(ms));
    const offset = bucket ? localUtcOffset(bucket.startedAt) : "";
    const label = seenLabels.has(rawClock)
      ? offset !== ""
        ? `${rawClock} ${offset}`
        : `${rawClock} (2)`
      : rawClock;
    seenLabels.add(rawClock);
    slots.push({
      key: bucket?.startedAt ?? String(ms),
      label,
      value: bucket ? (bucket.sum ?? bucket.mean) : null,
    });
  }
  return slots;
}

/** Larger accessible SVG series chart for SignalDetailPage (bars or broken line). */
export function DetailSeriesChart({
  slots,
  kind,
  ariaLabel,
}: {
  slots: readonly { key: string; label: string; value: number | null }[];
  kind: "bars" | "line";
  ariaLabel: string;
}) {
  const w = 640;
  const h = 140;
  const padX = 12;
  const padTop = 12;
  const padBottom = 24;
  const plotH = h - padTop - padBottom;
  const plotW = w - padX * 2;
  const present = slots
    .map((s) => s.value)
    .filter((v): v is number => v !== null);
  if (present.length === 0) return null;

  const maxVal = Math.max(...present);
  const minVal = kind === "bars" ? 0 : Math.min(...present);
  const span = maxVal - minVal || 1;
  const count = Math.max(1, slots.length);
  const stepLabelEvery = count <= 12 ? 1 : Math.max(1, Math.ceil(count / 7));

  if (kind === "line") {
    const path: string[] = [];
    const points: { x: number; y: number; key: string }[] = [];
    const denom = Math.max(1, count - 1);
    slots.forEach((slot, idx) => {
      if (slot.value === null) return;
      const x = padX + (count === 1 ? plotW / 2 : (idx / denom) * plotW);
      const y =
        padTop + plotH - ((slot.value - minVal) / span) * (plotH - 8) - 4;
      points.push({ x, y, key: slot.key });
      const prevNull = slots[idx - 1]?.value == null;
      path.push(`${prevNull ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    });

    return (
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        className="h-[150px] w-full"
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={w - padX}
          y2={padTop + plotH}
          stroke="var(--line)"
          strokeWidth="1"
        />
        <path
          d={path.join(" ")}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {points.map((pt) => (
          <circle
            key={pt.key}
            cx={pt.x}
            cy={pt.y}
            r="3.5"
            fill="var(--accent)"
          />
        ))}
        {slots.map((slot, idx) => {
          if (idx % stepLabelEvery !== 0 && idx !== count - 1) return null;
          const x = padX + (count === 1 ? plotW / 2 : (idx / denom) * plotW);
          return (
            <text
              key={slot.key}
              x={x}
              y={h - 6}
              textAnchor="middle"
              fill="var(--muted)"
              fontSize="10"
            >
              {slot.label}
            </text>
          );
        })}
      </svg>
    );
  }

  const gap = count > 24 ? 2 : 5;
  const latest = slots.findLastIndex((slot) => slot.value !== null);
  const bw = Math.max(3, (plotW - gap * (count - 1)) / count);
  return (
    <svg
      role="img"
      aria-label={ariaLabel}
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      className="h-[150px] w-full"
    >
      <line
        x1={padX}
        y1={padTop + plotH}
        x2={w - padX}
        y2={padTop + plotH}
        stroke="var(--line)"
        strokeWidth="1"
      />
      {slots.map((slot, idx) => {
        const x = padX + idx * (bw + gap);
        const cx = x + bw / 2;
        const showLabel = idx % stepLabelEvery === 0 || idx === count - 1;
        return (
          <g key={slot.key}>
            {slot.value !== null ? (
              <rect
                x={x.toFixed(1)}
                y={(
                  padTop +
                  plotH -
                  Math.max(4, (slot.value / (maxVal || 1)) * (plotH - 4))
                ).toFixed(1)}
                width={bw.toFixed(1)}
                height={Math.max(
                  4,
                  (slot.value / (maxVal || 1)) * (plotH - 4),
                ).toFixed(1)}
                rx={Math.min(4, bw / 2)}
                fill={idx === latest ? "var(--accent)" : "var(--mark)"}
              />
            ) : (
              <rect
                x={x.toFixed(1)}
                y={(padTop + plotH - 3).toFixed(1)}
                width={bw.toFixed(1)}
                height={3}
                rx={1.5}
                fill="var(--line)"
                opacity={0.7}
              />
            )}
            {showLabel && (
              <text
                x={cx}
                y={h - 6}
                textAnchor="middle"
                fill="var(--muted)"
                fontSize="10"
              >
                {slot.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
