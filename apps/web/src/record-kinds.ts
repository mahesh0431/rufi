import type { PageKind, RecordRow } from "@rufi/contracts/record";

/** The pages, in the sidebar's order, by their title: results have two. */
export const KIND_TITLES: Record<PageKind, string> = {
  lab_result: "Lab results",
  measurement: "Measurements",
  medicine_use: "Medicines",
  visit: "Visits",
  condition: "Conditions",
  allergy: "Allergies",
  symptom: "Symptoms",
  care_event: "Care events",
};

export const isPageKind = (kind: string): kind is PageKind =>
  Object.hasOwn(KIND_TITLES, kind);

/** The page a row shows on: a result's by its category. */
export const pageOf = (row: RecordRow): PageKind | undefined => {
  if (row.kind === "result") {
    return row.category === "measurement" ? "measurement" : "lab_result";
  }
  return isPageKind(row.kind) ? row.kind : undefined;
};
