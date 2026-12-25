// A visit brief as plain text, to paste anywhere: where it came from, whether
// the record changed since, the brief, its trends and its Sources. It goes to
// other people, as the PDF does, so a source never quotes the person's chat.
import { BRIEF_CHANGED, type Brief } from "@rufi/contracts/briefs";

export function briefText(brief: Brief): string {
  const trends =
    brief.charts !== undefined && brief.charts.length > 0
      ? [
          [
            "Trends",
            ...brief.charts.map((chart) => {
              const unit =
                chart.unit !== undefined && chart.unit.trim() !== ""
                  ? ` (${chart.unit.trim()})`
                  : "";
              const series = chart.points
                .map((p) => {
                  const val =
                    p.label ??
                    (p.secondValue !== undefined
                      ? `${String(p.value)}/${String(p.secondValue)}`
                      : String(p.value));
                  return `${p.date}: ${val}`;
                })
                .join(", ");
              return `- ${chart.title}${unit}: ${series}`;
            }),
          ].join("\n"),
        ]
      : [];
  const sources = brief.sources.map(
    (source) =>
      `- ${source.kind}: ${source.whatToShare}${source.changedSince ? ", changed since" : ""} (${source.fromToShare})`,
  );
  return [
    `Visit brief\n${brief.origin}`,
    ...(brief.changedSince ? [BRIEF_CHANGED] : []),
    brief.markdown,
    ...trends,
    ["Sources", ...sources].join("\n"),
  ].join("\n\n");
}
