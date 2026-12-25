// What a visit brief's page gets from Rufi's local API.
import { Schema } from "effect";

/** What a brief says, on its page and wherever it goes, once the record changed. */
export const BRIEF_CHANGED =
  "The record changed since this brief was made. The brief stays as it was; ask Rufi in the chat for a new one to include the changes.";

/** One record a brief cites, as Rufi has it saved. */
export const BriefSource = Schema.Struct({
  /** The record's kind in words: "Medicine use", "Result". */
  kind: Schema.String,
  /** The record as the brief cited it: "HbA1c 6.8 % · 12 Aug 2026". */
  what: Schema.String,
  /** The same for a brief that leaves Rufi: never the person's chat words. */
  whatToShare: Schema.String,
  /** Where that record came from, in words, for the person's own screen. */
  from: Schema.String,
  /** The same for a brief that leaves Rufi: never the person's chat words. */
  fromToShare: Schema.String,
  /** A save changed this record after the brief cited it. */
  changedSince: Schema.Boolean,
  /** The record to open: this one, or the result that amends it now; null once removed. */
  record: Schema.NullOr(
    Schema.Struct({ kind: Schema.String, id: Schema.String }),
  ),
});
export type BriefSource = typeof BriefSource.Type;

/** One plotted point in a visit brief trend chart. */
export const BriefChartPoint = Schema.Struct({
  /** ISO date ('2026-08-12', '2026-08') or concise period label ('Sep 2026'). */
  date: Schema.String,
  /** Primary numeric value. */
  value: Schema.Finite,
  /** Optional second numeric value (e.g. diastolic blood pressure). */
  secondValue: Schema.optionalKey(Schema.Finite),
  /** Optional exact printed value label (e.g. '6.8', '<5', '128/84'). */
  label: Schema.optionalKey(Schema.String),
  /** Optional lab flag as printed (e.g. 'High', 'Low'). */
  flag: Schema.optionalKey(Schema.String),
});
export type BriefChartPoint = typeof BriefChartPoint.Type;

/** Optional reference range displayed as a soft neutral band on a brief chart. */
export const BriefChartReference = Schema.Struct({
  low: Schema.optionalKey(Schema.Finite),
  high: Schema.optionalKey(Schema.Finite),
  /** Printed range text (e.g. '4.0 - 5.6', '<100'). */
  label: Schema.optionalKey(Schema.String),
});
export type BriefChartReference = typeof BriefChartReference.Type;

/** An immutable declarative trend chart embedded in a visit brief and its PDF. */
export const BriefChart = Schema.Struct({
  title: Schema.String,
  unit: Schema.optionalKey(Schema.String),
  /** Saved test id when deterministically loaded from saved results. */
  testId: Schema.optionalKey(Schema.String),
  reference: Schema.optionalKey(BriefChartReference),
  points: Schema.Array(BriefChartPoint),
});
export type BriefChart = typeof BriefChart.Type;

/** A visit brief: the AI's Markdown as written, optional trend charts, and its Sources built by Rufi. */
export const Brief = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  /** Where the brief came from, in words: "Prepared by Rufi (AI) on …". */
  origin: Schema.String,
  markdown: Schema.String,
  /** A save after the brief was made changed the record. */
  changedSince: Schema.Boolean,
  /** Optional grounded trend charts saved immutably with the brief. */
  charts: Schema.optionalKey(Schema.Array(BriefChart)),
  sources: Schema.Array(BriefSource),
});
export type Brief = typeof Brief.Type;

export const BriefPage = Schema.Struct({ brief: Brief });

/** One saved visit brief in a person's Visit briefs list, newest first. */
export const BriefSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  createdAt: Schema.String,
  recordVersion: Schema.Int,
  /** A save after the brief was made changed the record. */
  changedSince: Schema.Boolean,
  citedCount: Schema.Int,
  chartCount: Schema.Int,
  /** Readable content only with include=body. Sources resolve on open. */
  markdown: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(Schema.String),
  charts: Schema.optionalKey(Schema.Array(BriefChart)),
});
export type BriefSummary = typeof BriefSummary.Type;

export const BriefList = Schema.Struct({
  briefs: Schema.Array(BriefSummary),
});
export type BriefList = typeof BriefList.Type;
