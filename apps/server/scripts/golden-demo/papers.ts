// Reading copies and draft fields for the fictional originals in papers/.
import { shownDate } from "../../src/core/record/dates.ts";
export type TestKey = keyof typeof tests;
type Row = [TestKey, string | number, string?, string?];
export const tests = {
  a1: ["HbA1c", "Sugar", "%", "4.0–5.6"],
  glu: ["Fasting glucose", "Sugar", "mg/dL", "70–99"],
  urine: ["Urine glucose", "Sugar", null, "Negative"],
  gfr: ["eGFR", "Kidney", "mL/min/1.73 m²", "≥60"],
  acr: ["UACR", "Kidney", "mg/g", "<30"],
  b12: ["Vitamin B12", "Vitamins", "pg/mL", "200–900"],
  fol: ["Folate", "Vitamins", "ng/mL", "4.0–20.0"],
  hb: ["Haemoglobin", "Blood", "g/dL", "12.0–15.5"],
  mcv: ["MCV", "Blood", "fL", "80–100"],
  tsh: ["TSH", "Thyroid", "mIU/L", "0.4–4.0"],
  ft: ["Free T4", "Thyroid", "ng/dL", "0.8–1.8"],
  crp: ["CRP", "Inflammation", "mg/L", "<10"],
  ldl: ["LDL", "Lipids", "mg/dL", "<100"],
  hdl: ["HDL", "Lipids", "mg/dL", "≥40"],
  tg: ["Triglycerides", "Lipids", "mg/dL", "<150"],
  alt: ["ALT", "Liver", "U/L", "7–35"],
  ck: ["CK", "Muscle", "U/L", "26–192"],
  bp: ["Blood Pressure", "Vitals", "mmHg"],
  wt: ["Weight", "Vitals", "kg"],
} as const;
export const clinic = "Paperboat Family Clinic",
  fern = "Fern Arch Endocrinology";
export const letter = `## History
Fatigue since mid-March. Intermittent tingling in both feet since 2 April. Long-term metformin use for type 2 diabetes.

## Examination
Gait normal. Strength preserved in both legs.

## Impression
Vitamin B12 deficiency (158 pg/mL on 10 April). Metformin may contribute. Diabetes is another possible explanation for the tingling.

## Plan
Start oral B12 and continue metformin. Review symptoms and repeat B12 in July.`;
export const prescription = `Cyanocobalamin 1,000 mcg orally once daily at 8 am.\nContinue metformin extended release 1,000 mg with dinner.`;
const note = `Tab. Thyroxine 75 mcg, 6 am, empty stomach.\nB’fast after 1 hr.\nCalcium + D3: NOT with b’fast → after dinner\nRpt TSH, FT4 in 8 wks`;
const schedule = `06:00   Thyroxine 75 mcg with water\n07:00   Breakfast\n19:00   Calcium + D3 with dinner`;
const lab = "Paperboat Lab",
  fa = "Fern Arch Lab";
const page = (
  issuer: string,
  no: string,
  date: string,
  title: string,
  rows: Row[] = [],
  body = "",
) => ({
  issuer,
  no,
  date,
  title,
  rows,
  body,
});
type Page = ReturnType<typeof page>;
const april = (title: string, rows: Row[]) =>
  page(lab, "PB-0410", "2026-04-10", title, rows);
export const papers = {
  A: {
    files: ["paperboat-checkup-2026-04.pdf"],
    pages: [
      april("Diabetes & renal function", [
        ["a1", "7.0", "High"],
        ["glu", 127, "High"],
        ["gfr", 91],
        ["acr", 12],
        ["urine", "Negative"],
      ]),
      april("Vitamins, blood & thyroid", [
        ["b12", 158, "Low", "Cobalamin"],
        ["fol", 9.2],
        ["hb", 12.6],
        ["mcv", 94],
        ["tsh", 2.4],
        ["crp", "<5"],
      ]),
      page(clinic, "RX-0411", "2026-04-11", "Prescription", [], prescription),
      page(clinic, "PB-V4", "2026-04-11", "Clinic letter", [], letter),
    ],
  },
  B: {
    files: ["fern-thyroid-2025-09.pdf"],
    pages: [
      page(fa, "FA-0912", "2025-09-12", "Thyroid & glycaemic profile", [
        ["tsh", 3.6],
        ["ft", 0.91],
        ["a1", 7.2, "High"],
      ]),
    ],
  },
  C: {
    files: ["fern-thyroid-amendment-2025-09.pdf"],
    pages: [
      page(
        fa,
        "FA-0912-A",
        "2025-09-12",
        "Amended report",
        [["tsh", 6.3, "High"]],
        "Issued 15 Sep 2025 for specimen FA-0912. Previous TSH 3.6 mIU/L withdrawn. Digits transposed during transcription. All other results unchanged.",
      ),
    ],
  },
  D: {
    files: ["fern-prescription.jpg", "fern-daily-schedule.jpg"],
    pages: [
      page(fern, "FA-R19", "2025-09-19", "Prescription", [], note),
      page(fern, "FA-R19 / 2", "2025-09-19", "Daily schedule", [], schedule),
    ],
  },
  E: {
    files: ["paperboat-review-2026-12.pdf"],
    pages: [
      page(lab, "PB-1211-A", "2026-12-11", "Endocrine & renal review", [
        ["b12", 568],
        ["tsh", 2.3],
        ["ft", 1.17],
        ["gfr", 89],
        ["acr", 11],
        ["a1", 6.7, "High"],
      ]),
    ],
  },
  F: {
    files: ["Paperboat_Diagnostic_Lipid_Panel_Dec2026_Scan.pdf"],
    pages: [
      page(lab, "PB-1222", "2026-12-22", "Lipid panel", [
        ["ldl", 98],
        ["hdl", 54],
      ]),
    ],
  },
  G: {
    files: ["IMG_20261223_184211.jpg"],
    pages: [
      page(
        clinic,
        "PB-R23",
        "2026-12-23",
        "Referral",
        [],
        "Dr Iyer · Fern Arch Endocrinology\n29 December 2026 at 10:30\nThyroid review",
      ),
    ],
  },
  H: {
    files: ["paperboat-ravi-2026-12.pdf"],
    pages: [
      page(lab, "PB-1211-R", "2026-12-11", "Lipid panel", [
        ["ldl", 162, "High", "Calculated LDL"],
        ["hdl", 41],
        ["tg", 145],
      ]),
    ],
  },
};
export type Paper = keyof typeof papers;
export function rows(k: Paper, p: Page) {
  return p.rows.map(([key, v, flag, alias], at) => {
    const [name, , unit, range] = tests[key];
    const context =
      key === "glu" || ["ldl", "hdl", "tg"].includes(key)
        ? "Fasting"
        : k === "E" && key === "tsh"
          ? "Morning, before dose"
          : undefined;
    const value = String(v),
      faint = k === "F" && key === "ldl";
    const quote = [
      alias || name,
      faint ? "9[8?]" : value,
      unit,
      range,
      flag,
      context,
    ]
      .filter(Boolean)
      .join(" | ");
    return {
      key,
      fields: {
        quote,
        test_name: alias || name,
        value_text: value,
        comparator: v === "<5" ? "<" : undefined,
        value_number: v === "Negative" ? undefined : v === "<5" ? 5 : Number(v),
        ...(unit && { unit }),
        reference_range: range,
        ...(flag && { flag_text: flag }),
        ...(context && { context_text: context }),
        // The scan's rows, where the page has them.
        ...(k === "F" && { bbox: [0.075, 0.336 + at * 0.0635, 0.85, 0.062] }),
        ...(faint && { worth_a_look: "The last digit is faint and smudged." }),
      },
    };
  });
}
export function copy(k: Paper, p: Page) {
  if (k === "G")
    return "Referral\n[Glare obscures writing]\nFICTIONAL · DEMO ONLY";
  return [
    p.issuer,
    p.no,
    k === "H" ? "Ravi Nair" : "Asha Nair",
    shownDate(p.date),
    p.title,
    !p.rows.length && (p.issuer === clinic ? "Dr Mehra" : "Dr Iyer"),
    p.body,
    ...rows(k, p).map((r) => r.fields.quote),
    k === "E" && "Previous · 10 Jul 2026 | Vitamin B12 | 512 | pg/mL",
    "FICTIONAL · DEMO ONLY",
  ]
    .filter(Boolean)
    .join("\n");
}

export function description(key: Paper, page: number) {
  const [title, summary] =
    key === "A"
      ? page === 3
        ? ["Prescription, Dr Mehra", "Start oral B12 and continue metformin."]
        : page === 4
          ? [
              "Clinic letter, Dr Mehra",
              "Fatigue, tingling and vitamin B12 deficiency.",
            ]
          : [
              "Diabetes, kidney and B12 labs",
              "Blood and urine results from the April checkup.",
            ]
      : {
          B: [
            "Thyroid and blood sugar",
            "TSH, free T4 and HbA1c from Fern Arch.",
          ],
          C: ["Amended thyroid report", "The lab corrected TSH to 6.3 mIU/L."],
          D: [
            "Prescription, Dr Iyer",
            "Thyroxine before breakfast and calcium with dinner.",
          ],
          E: ["December review", "B12, thyroid, kidney and HbA1c results."],
          F: ["Lipid panel", "Check the last digit of LDL."],
          G: ["Referral", "Glare obscures the writing."],
          H: ["Lipid panel", "LDL, HDL and triglycerides from Paperboat Lab."],
        }[key];
  return { title, summary };
}

export function extracts(key: Paper, reading: number) {
  const medicine = (
    page: number,
    name: string,
    quote: string,
    directions: string,
  ) => ({
    kind: "medicine_use",
    page,
    reading,
    quote,
    fields: { name, directions },
  });
  if (key === "D")
    return [
      medicine(
        1,
        "Thyroxine",
        "Tab. Thyroxine 75 mcg, 6 am, empty stomach.",
        "At 6 am on an empty stomach",
      ),
      medicine(
        1,
        "Calcium + D3",
        "Calcium + D3: NOT with b’fast → after dinner",
        "With dinner",
      ),
    ];
  if (key !== "A") return [];
  return [
    medicine(
      3,
      "Cyanocobalamin",
      "Cyanocobalamin 1,000 mcg orally once daily at 8 am.",
      "Once daily at 8 am",
    ),
    medicine(
      3,
      "Metformin",
      "Continue metformin extended release 1,000 mg with dinner.",
      "With dinner",
    ),
    {
      kind: "visit",
      page: 4,
      reading,
      quote: "Fatigue since mid-March.",
      fields: {
        doctor: "Dr Mehra",
        reason: "Fatigue and tingling",
        as_written: letter,
      },
    },
    {
      kind: "condition",
      page: 4,
      reading,
      quote: "Vitamin B12 deficiency (158 pg/mL on 10 April).",
      fields: { name: "Vitamin B12 deficiency" },
    },
  ];
}
