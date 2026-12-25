// Asha and Ravi Nair are fictional. The papers and clinical history stay
// fixed. The last few conversations and dose log move with the demo date.
import assert from "node:assert/strict";
import { v7 as uuid } from "uuid";
import {
  databasePath,
  openReadOnly,
  type Store,
} from "../../src/core/store/database.ts";
import { transcripts } from "../../src/core/chat/transcript.ts";
import { changeProfile } from "../../src/core/record/profile.ts";
import { doseLog } from "../../src/core/doses/log.ts";
import { local, date, hillWalk } from "./dates.ts";
import { shownDate as shown } from "../../src/core/record/dates.ts";
import {
  clinic,
  fern,
  prescription,
  papers,
  type TestKey,
  tests,
  letter,
} from "./papers.ts";
import { add, replay, type Link } from "./replay.ts";

type Panel = Partial<Record<TestKey, string | number>>;
const privateNote =
  "Slept badly this week, there was a fight with my sister about Amma's house. Please keep that out of the doctor's copy.";

const change = (kind: string, id: string, fields: object, more = {}) => ({
  kind,
  action: "change",
  id,
  fields,
  ...more,
});
const atVisit = (ref: string) => ({ from: [{ visit: { ref } }] });
const visit = (
  ref: string,
  day: string,
  setting: string,
  reason: string,
  as_written: string,
  from?: object[],
) =>
  add(
    "visit",
    {
      date: date(day),
      setting,
      doctor: ref === "v3" ? "Dr Iyer" : "Dr Mehra",
      place: ref === "v3" ? fern : clinic,
      reason,
      as_written,
    },
    { ref, from },
  );
const condition = (name: string, start: string, more = {}, fields = {}) =>
  add(
    "condition",
    {
      name,
      recognised: date(start),
      certainty: "diagnosed",
      status: "ongoing",
      ...fields,
    },
    more,
  );
const symptom = (
  name: string,
  onset: string,
  location: string,
  ended?: string,
  extra = {},
) =>
  add("symptom", {
    name,
    onset: date(onset),
    location,
    severity: "Mild",
    status: ended ? "resolved" : "ongoing",
    ...(ended && { ended: date(ended) }),
    ...extra,
  });
const med = (
  name: string,
  strength: string,
  started: string,
  time: string | null,
  directions: string,
  purpose: string,
  more = {},
  extra = {},
) =>
  add(
    "medicine_use",
    {
      name,
      strength,
      amount: "1 tablet",
      route: "Oral",
      started: date(started),
      status: "current",
      directions,
      purpose,
      ...(time && { times: [time] }),
      ...extra,
    },
    more,
  );
const follow = (
  title: string,
  due: string,
  about: Link,
  status = "open",
  outcome?: string,
) =>
  add("follow_up", {
    title,
    due: due === "next_visit" ? due : date(due),
    about: [about],
    status,
    outcome,
  });
const calcium =
  "Calcium carbonate (equivalent to elemental calcium) + cholecalciferol (vitamin D3)";
const v1 =
  "I saw Dr Mehra at Paperboat on 13 Jan. High cholesterol, so I started atorvastatin 20 mg at 9 pm and short walks.";
const v2 =
  "On 15 March I called Dr Mehra about the aches in both thighs. Stop the 20 mg and repeat CK if it persists. Restart at 10 mg once settled.";
const v5 =
  "Came back from the train trip with fever and throat pain. Dr Mehra said on video it's likely viral, rest and fluids, call if it gets worse. Paracetamol 500 mg if needed.";
const july = {
  a1: 6.8,
  b12: 512,
  ldl: 96,
  alt: 24,
  hdl: 52,
  tg: 129,
  glu: 6.4,
};
const jan = { a1: 7.8, ldl: 161, alt: 24, tsh: 2.2, b12: 352, gfr: 92 },
  mar = { ldl: 86, alt: 44, ck: 114 },
  jul = { tsh: 3.8, ldl: 101, alt: 26, a1: 7.3, b12: 269 },
  nov = { tsh: 2.6, ft: 1.13, a1: 7.4, b12: 218, acr: 14 };
function diary(day: string, values: Panel) {
  return (Object.keys(values) as TestKey[]).map((key) => {
    const v = values[key];
    const [name, , unit, range] = tests[key],
      bp = key === "bp",
      sgpt = values === jan && key === "alt",
      si = key === "glu";
    const [number, second] = String(v).split("/").map(Number);
    return {
      key,
      quote:
        day === "2025-01-13"
          ? "Seated BP 148/90, 76.2 kg"
          : bp
            ? `Clinic BP seated ${String(v)}`
            : key === "wt"
              ? `weight ${String(v)} kg`
              : `${sgpt ? "SGPT" : name} ${String(v)}`,
      fields: {
        test: sgpt ? "SGPT" : name,
        value: String(v),
        number,
        test_number: si ? 116 : number,
        unit: si ? "mmol/L" : unit,
        measured: date(day),
        ...(values === mar && range && key !== "ldl" && { range }),
        ...(bp && {
          second_number: second,
          test_second_number: second,
          context: "Clinic, seated",
        }),
        ...(["glu", "ldl", "tg", "hdl"].includes(key) && {
          context: "Fasting",
        }),
      },
    };
  });
}
const vitals = (day: string, bp: string, wt: string) => diary(day, { bp, wt });
const diaryLine = (day: string, values: Panel) =>
  shown(day) +
  " · " +
  diary(day, values)
    .map(
      ({ fields: f }) =>
        `${f.test} ${f.value} ${f.unit ?? ""}${f.range ? " (" + f.range + ")" : ""}`,
    )
    .join(", ");

export async function story(store: Store, home: string, now: Date) {
  const { db, query } = store;
  const welcome = new Date("2025-09-12T17:30").toISOString();
  const chats = transcripts(store, () => welcome);
  for (const k of [
    "first_run.understood",
    "first_run.sign_in_skipped",
    "first_run.done",
    "emergency_region",
  ])
    await chats.saveSetting(k, k === "emergency_region" ? "IN" : welcome);
  // Welcome can only create one person. Give both family members stable
  // demo IDs, then save each profile with the welcome form's writer.
  for (const [id, name, birth_date, height] of [
    ["asha", "Asha Nair", "1972-08-19", 159],
    ["ravi", "Ravi Nair", "1969-03", 173],
  ] as const) {
    db.prepare("INSERT INTO people(id,display_name) VALUES (?,?)").run(
      id,
      name,
    );
    db.prepare("INSERT INTO profiles(id,person_id) VALUES (?,?)").run(id, id);
    db.prepare("INSERT INTO chats(id,person_id,created_at) VALUES (?,?,?)").run(
      uuid(),
      id,
      welcome,
    );
    await query.transaction().execute((trx) =>
      changeProfile(
        trx,
        { personId: id, form: "welcome", sending: uuid(), now: welcome },
        {
          birth_date: date(birth_date),
          height: { value: height, unit: "cm" },
          sex_for_ranges: id === "asha" ? "female" : "male",
          ...(id === "asha" && { blood_group: "B+" }),
        },
      ),
    );
  }
  const reader = openReadOnly(databasePath(home));
  assert(reader);
  try {
    const {
      begin,
      end,
      save,
      brief,
      tool,
      id,
      result,
      medicine,
      ref,
      rxPage,
      evidence,
      members,
      readingFinished,
      savedTest,
      doc,
    } = replay(store, reader, home, "asha");
    await begin(
      "2025-09-12T18:10",
      `I've had thyroid since 2018 and sugar since 2021. I work at a school library in Kochi. Please save today's report and these notes from my diary, sorry if it's messy. Lipids are fasting.

${diaryLine("2025-01-10", jan)}
${diaryLine("2025-03-14", mar)}
${diaryLine("2025-07-18", jul)}

${v1} Seated BP 148/90, 76.2 kg. Mild aches on and off from 28 Feb. ${v2} Last 20 mg on 14 March. Fine by 25 March so we dropped CK. Back on 10 mg at 9 pm from 29 March.

One tablet each by mouth. Levothyroxine sodium 75 mcg at 6 am on an empty stomach since 2018, metformin ER 1,000 mg with dinner at 7 since 2021. Remind me for thyroid and atorvastatin. Also a calcium tablet with breakfast at 6:30 since 2 June. My sister swears by it for knees. Forgot to tell the doctor. Label says calcium carbonate 500 mg elemental + D3 400 IU.

Amoxicillin allergy confirmed in 2016, severe hives and lip swelling, went to urgent care. Maybe adhesive tape too, mild itchy rash under a dressing in 2023.`,
      ["B"],
    );
    await save(
      [
        visit("v1", "2025-01-13", "Clinic", "High cholesterol", v1),
        visit("v2", "2025-03-15", "Phone", "Thigh aches", v2),
        condition("Hypothyroidism", "2018"),
        condition("Type 2 diabetes", "2021"),
        condition("Dyslipidaemia", "2025-01-13", atVisit("v1")),
        symptom("Thigh aches", "2025-02-28", "Both thighs", "2025-03-25", {
          intermittent: true,
        }),
        add("allergy", {
          substance: "Amoxicillin",
          status: "active",
          certainty: "confirmed",
          reaction: "Severe hives with lip swelling, urgent care",
          reacted: date("2016"),
        }),
        add("allergy", {
          substance: "Adhesive tape",
          status: "active",
          certainty: "suspected",
          reaction: "Mild itchy rash under dressing",
          reacted: date("2023"),
        }),
        med(
          "Levothyroxine sodium",
          "75 mcg",
          "2018",
          "06:00",
          "At 6 am on an empty stomach",
          "Hypothyroidism",
          {},
          { remind: true },
        ),
        med(
          "Metformin hydrochloride extended release",
          "1,000 mg",
          "2021",
          "19:00",
          "With dinner at 7 pm",
          "Type 2 diabetes",
        ),
        med(
          "Atorvastatin",
          "20 mg",
          "2025-01-13",
          "21:00",
          "At 9 pm",
          "Cholesterol",
          { from: [{ visit: { ref: "v1" } }, { visit: { ref: "v2" } }] },
          { status: "stopped", ended: date("2025-03-14") },
        ),
        med(
          "Atorvastatin",
          "10 mg",
          "2025-03-29",
          "21:00",
          "At 9 pm",
          "Cholesterol",
          atVisit("v2"),
          { remind: true },
        ),
        med(
          calcium,
          "500 mg elemental calcium + 400 IU",
          "2025-06-02",
          "06:30",
          "With breakfast at 6:30 am",
          "Knees",
          {},
          { display_name: "Calcium + vitamin D3" },
        ),
      ],
      [
        ...diary("2025-01-10", jan),
        ...diary("2025-03-14", mar),
        ...diary("2025-07-18", jul),
        ...vitals("2025-01-13", "148/90", "76.2"),
      ],
      "B",
    );
    await save([
      follow(
        "Recheck CK if thigh aches persist",
        "2025-03-25",
        ref("symptom", id("symptoms", "name='Thigh aches'")),
        "dropped",
        "Aches resolved after stopping 20 mg",
      ),
    ]);
    await end(
      "Saved your diary and the Fern Arch report. Your two reminders are on.",
    );
    await begin(
      "2025-09-13T09:20",
      "My yearly thyroid review with Dr Iyer is booked for the 19th. Can I have a short note to take along?",
    );
    const thy = medicine("Levothyroxine sodium"),
      ca = medicine(calcium);
    await brief(
      `# Thyroid Review — Sep 2025

Yearly review with Dr Iyer on 19 September.

## Latest tests
12 September 2025 · TSH 3.6 mIU/L, in range. Free T4 0.91 ng/dL.

## Morning routine
Levothyroxine 75 mcg at 6 am. Calcium with vitamin D3 at breakfast, 6:30 am.

## Question
When should I repeat my thyroid tests?`,
      ["tsh"],
      [
        ref("result", result("ft", "2025-09-12")),
        ref("medicine_use", thy),
        ref("medicine_use", ca),
      ],
    );
    await end("Your note is ready for the 19th.");
    await begin(
      "2025-09-15T17:21",
      "The lab sent a correction for Friday. Please replace the TSH with 6.3.",
      ["C"],
    );
    await save([], [], "C");
    assert(doc.C);
    await end(
      `Updated [TSH](rufi:/tests/${savedTest("tsh")}?open=${result("tsh", "2025-09-12")}) from the [amendment](rufi:/documents/${doc.C}).`,
    );
    await begin(
      "2025-09-19T19:38",
      "Please save today’s visit and both photos. I’m keeping the 6 am tablet, waiting till 7 for breakfast and moving calcium to dinner at 7 pm from today. Add the recheck for 14 Nov. Clinic BP seated 144/88, weight 74.8 kg.",
      ["D"],
    );
    await save(
      [
        visit(
          "v3",
          "2025-09-19",
          "Clinic",
          "Annual thyroid review",
          papers.D.pages.map((p) => p.body).join("\n\n"),
          [1, 2].map((page) => ({ document: doc.D, page })),
        ),
        change(
          "medicine_use",
          ca,
          { directions: "With dinner at 7 pm", times: ["19:00"] },
          { from: [{ visit: { ref: "v3" } }, evidence("D", 1, 2)] },
        ),
        change(
          "medicine_use",
          thy,
          { directions: "At 6 am with water, breakfast one hour later" },
          { from: [{ visit: { ref: "v3" } }, evidence("D", 1, 1)] },
        ),
      ],
      vitals("2025-09-19", "144/88", "74.8"),
    );
    const v3 = id("visits", "date='2025-09-19'");
    await save([
      follow(
        "Repeat thyroid tests after changing calcium time",
        "2025-11-14",
        ref("visit", v3),
      ),
    ]);
    await end("Calcium is now on your dinner schedule.");
    await begin(
      "2026-04-11T18:30",
      `By evening I'm finished. I sit down after work and don't get up. Since 15 March. And my toes tingle, both feet, on and off since 2 April. Please save the packet and today's visit. I started the B12 at 8 this morning. Clinic BP seated 140/86, weight 73.4 kg.

I did the November recheck, please mark it done. We had a family wedding, lots of sweets and no walks for a month.
${diaryLine("2025-11-14", nov)}
Retinal screening at Paperboat Eye Room on 18 Dec 2025, no retinopathy.`,
      ["A"],
    );
    await save(
      [
        visit(
          "v4",
          "2026-04-11",
          "Clinic",
          "Fatigue and tingling",
          letter + "\n\n## Prescription\n" + prescription,
          [rxPage(3), evidence("A", 4, 1)],
        ),
        condition("Vitamin B12 deficiency", "2026-04-11", {
          from: [{ visit: { ref: "v4" } }, evidence("A", 4, 2)],
        }),
        med(
          "Cyanocobalamin",
          "1,000 mcg",
          "2026-04-11",
          "08:00",
          "Once daily at 8 am",
          "Vitamin B12 deficiency",
          { from: [{ visit: { ref: "v4" } }, evidence("A", 3, 1)] },
        ),
        {
          kind: "medicine_use",
          action: "link",
          id: medicine("Metformin hydrochloride extended release"),
          from: [evidence("A", 3, 2)],
        },
        symptom("Fatigue", "2026-03-15", "General", undefined, {
          severity: "Limits evening walks",
        }),
        symptom("Tingling", "2026-04-02", "Toes of both feet", undefined, {
          intermittent: true,
        }),
        change("follow_up", id("follow_ups", "status='open'"), {
          status: "done",
          outcome: "TSH 2.6, free T4 1.13",
        }),
        add("care_event", {
          type: "procedure",
          name: "Retinal screening",
          date: date("2025-12-18"),
          provider: "Paperboat Eye Room",
          details: "No retinopathy reported",
          status: "done",
        }),
      ],
      [...diary("2025-11-14", nov), ...vitals("2026-04-11", "140/86", "73.4")],
      "A",
    );
    const v4 = id("visits", "date='2026-04-11'");
    await save([
      {
        kind: "result",
        action: "link",
        id: result("b12", "2026-04-10"),
        from: [{ visit: v4 }],
      },
    ]);
    await end(
      `Saved the labs, prescription and [clinic letter](rufi:/visits/${v4}).`,
    );
    await begin(
      "2026-09-14T18:10",
      `${v5} That was 9 Sept. Feverish 7–10 Sept, sore throat 7–13 Sept, better now. Keep the tablets on my list.

Please add July too. Back to evening walks on 18 May, tingling gone by 26 June. Still taking B12. Seated clinic BP 137/85, 72.7 kg. Fasting labs
${diaryLine("2026-07-10", july)}`,
    );
    await save(
      [
        visit("v5", "2026-09-09", "Video", "Fever and sore throat", v5),
        condition(
          "Viral upper respiratory illness",
          "2026-09-09",
          atVisit("v5"),
          {
            certainty: "suspected",
            status: "resolved",
            resolved: date("2026-09-13"),
          },
        ),
        med(
          "Paracetamol",
          "500 mg",
          "2026-09-09",
          null,
          "As needed for fever or pain",
          "Fever or pain",
          atVisit("v5"),
        ),
        symptom("Feverishness", "2026-09-07", "General", "2026-09-10"),
        symptom("Sore throat", "2026-09-07", "Throat", "2026-09-13"),
        ...(
          [
            ["Fatigue", "2026-05-18"],
            ["Tingling", "2026-06-26"],
          ] as const
        ).map(([name, d]) =>
          change("symptom", id("symptoms", "name=?", name), {
            status: "resolved",
            ended: date(d),
          }),
        ),
        change("condition", id("conditions", "name='Vitamin B12 deficiency'"), {
          details: "Level back in range, Jul 2026; continuing replacement",
        }),
      ],
      [...diary("2026-07-10", july), ...vitals("2026-07-10", "137/85", "72.7")],
    );
    await end(
      "Saved the July results and the video visit. I’ve kept paracetamol as needed.",
    );
    await begin(
      "2026-12-11T18:04",
      "Save the six new results. I checked the B12, it says 568. Clinic BP seated 134/84, weight 71.6 kg. I had my flu shot at Paperboat on 16 October too.",
      ["E"],
    );
    await save(
      [
        add("care_event", {
          type: "immunisation",
          name: "Influenza vaccine",
          status: "done",
          date: date("2026-10-16"),
          provider: clinic,
        }),
      ],
      vitals("2026-12-11", "134/84", "71.6"),
      "E",
    );
    await end("Saved six results from 11 December.");
    const day = (n: number) => local(now, n),
      booking = shown(day(4)),
      later = date(day(60).slice(0, 7));
    const { sunday, onset } = hillWalk(now);
    const walk = "Sunday " + shown(sunday);
    const source = await begin(
      day(-3) + "T17:30",
      `Right calf is tight since the hill walk on ${walk}. Started on ${shown(onset)}, mild, comes and goes. Is this the statin thing again? Put it on my list for Dr Iyer at Fern Arch, ${booking} at 10:30. I meant to book my annual eye check by ${shown(day(-7))}. I need my home BP readings together for ${shown(day(0))}, and another HbA1c in ${later.words}.`,
    );
    const q = await tool("ask", {
      key: "Calf and follow-ups",
      details: `- Right calf tightness since ${shown(onset)}\n- Eye screening and home BP readings\n- Dr Iyer on ${booking} at 10:30, ask about the calf\n- Repeat HbA1c in ${later.words}`,
      question:
        "Save the symptom and these four follow-ups and the appointment?",
      answers: [
        {
          label: "Save all",
          description: "Keep the calf question for the visit.",
          recommended: true,
        },
        { label: "Not now", description: "Leave the list unchanged." },
      ],
    });
    await end();
    assert(q.id);
    await begin(day(-3) + "T17:32", "Save all", [], q.id);
    await save([
      {
        ...symptom("Calf tightness", onset, "Right calf", undefined, {
          intermittent: true,
          details: "After the hill walk on " + walk,
        }),
        source,
      },
    ]);
    const calf = id("symptoms", "name='Calf tightness'"),
      a1 = result("a1", "2026-12-11");
    await save(
      [
        follow(
          "Book annual retinal screening",
          day(-7),
          ref("condition", id("conditions", "name='Type 2 diabetes'")),
        ),
        follow(
          "Bring the home BP readings together",
          day(0),
          ref("result", result("bp", "2026-12-11")),
        ),
        add("visit", {
          status: "planned",
          date: date(day(4) + "T10:30"),
          doctor: "Dr Iyer",
          place: fern,
          reason: "Endocrinology",
          about: [
            ref("condition", id("conditions", "name='Hypothyroidism'")),
            ref("condition", id("conditions", "name='Type 2 diabetes'")),
            ref("symptom", calf),
          ],
        }),
        follow("Repeat HbA1c", later.date, ref("result", a1)),
        follow(
          "Ask about the new calf tightness",
          "next_visit",
          ref("symptom", calf),
        ),
      ].map((c) => ({ ...c, source })),
    );
    await end(
      "I’ve kept the calf question for Dr Iyer. The cause is still unclear.",
    );
    await begin(
      day(-2) + "T18:42",
      "Here’s my lipid scan and the referral slip for the visit. Can you read them?",
      ["F", "G"],
    );
    await readingFinished(
      "Finished reading the lipid scan and referral photo.",
    );
    await end(
      "Please check the last digit of LDL and retake the referral photo without glare. Neither file has added results.",
    );
    await begin(
      day(-1) + "T18:16",
      `Show my TSH before and after moving calcium to dinner. Please make a short brief for Dr Iyer on ${booking}.\n\n${privateNote}`,
    );
    const appointment = ref("visit", id("visits", "status='planned'"));
    const test = (key: TestKey) => ref("test", savedTest(key));
    const diagnosis = (name: string) =>
      ref("condition", id("conditions", "name=?", name));
    const drug = (name: string) => ref("medicine_use", medicine(name));
    const symptomLink = (name: string) =>
      ref("symptom", id("symptoms", "name=?", name));
    const thread = (
      name: string,
      key: TestKey,
      links: Link[],
      quote?: string,
    ) =>
      add(
        "thread",
        { name, main_test: savedTest(key), members: links },
        { quote },
      );
    await save([
      thread(
        "Thyroid",
        "tsh",
        [
          diagnosis("Hypothyroidism"),
          test("ft"),
          drug("Levothyroxine sodium"),
          drug(calcium),
          ref("visit", v3),
          ref("follow_up", id("follow_ups", "title LIKE 'Repeat thyroid%'")),
          appointment,
        ],
        privateNote,
      ),
      thread("Diabetes", "a1", [
        diagnosis("Type 2 diabetes"),
        test("glu"),
        test("gfr"),
        test("acr"),
        drug("Metformin hydrochloride extended release"),
        ref("care_event", id("care_events", "name='Retinal screening'")),
        ...members(
          "follow_ups",
          "follow_up",
          "title IN ('Repeat HbA1c','Book annual retinal screening')",
        ),
      ]),
      thread("Vitamin B12", "b12", [
        diagnosis("Vitamin B12 deficiency"),
        drug("Cyanocobalamin"),
        ref("visit", v4),
        symptomLink("Fatigue"),
        symptomLink("Tingling"),
      ]),
      thread("Cholesterol", "ldl", [
        diagnosis("Dyslipidaemia"),
        test("hdl"),
        test("tg"),
        ...members("medicine_uses", "medicine_use", "name='Atorvastatin'"),
        ...members("visits", "visit", "date IN ('2025-01-13','2025-03-15')"),
        symptomLink("Thigh aches"),
      ]),
    ]);
    await brief(
      `# Endocrinology Visit — ${booking}

## Thyroid
Levothyroxine 75 mcg at 6 am. Breakfast at 7 am. Calcium with D3 moved to dinner on 19 Sep 2025. The amended September TSH was 6.3 mIU/L. It was 2.6 in November and 2.3 on 11 Dec 2026.

## Diabetes and B12
Metformin ER 1,000 mg with dinner. HbA1c 6.7% on 11 Dec. B12 rose from 158 pg/mL in April to 512 in July and 568 in December. Continuing cyanocobalamin 1,000 mcg each morning.

## Other medicines and allergies
Atorvastatin 10 mg at 9 pm. Confirmed amoxicillin allergy with severe hives and lip swelling. Suspected adhesive tape rash.

## Questions for Dr Iyer
- When should B12 be checked again?
- What might explain the intermittent right calf tightness after a hill walk?
- How should I compare clinic and home blood pressure readings?`,
      ["tsh", "b12", "bp"],
      [
        ref("result", a1),
        ...members(
          "medicine_uses",
          "medicine_use",
          "status='current' AND times IS NOT NULL",
        ),
        ...members("allergies", "allergy"),
        ref("visit", v3),
        ref("visit", v4),
        ref("symptom", calf),
        appointment,
      ],
    );
    const points = db
      .prepare(
        `SELECT measured_at, value_text, test_number FROM results r
           WHERE r.person_id='asha' AND r.test_id=? AND NOT EXISTS
             (SELECT 1 FROM results n WHERE n.replaces_id=r.id)
           ORDER BY measured_at`,
      )
      .all(savedTest("tsh"));
    const chart = {
      type: "line",
      data: {
        labels: points.map((p) => shown(String(p.measured_at))),
        datasets: [
          {
            label: "TSH (mIU/L)",
            data: points.map((p) => ({
              x: shown(String(p.measured_at)),
              y: p.test_number,
              text: String(p.value_text) + " mIU/L",
            })),
          },
        ],
      },
      options: { responsive: true, maintainAspectRatio: false },
    };
    await end(
      `The first three TSH readings are from before the move to dinner on 19 Sep 2025. The last three are from after it.\n\n` +
        "```rufi-visual\n" +
        `<div style="height:240px"><script type="application/json" data-rufi-chart aria-label="TSH before and after moving calcium to dinner">${JSON.stringify(chart)}</script></div><button data-rufi-open="rufi:/tests/${savedTest("tsh")}">Open TSH results</button>\n` +
        "```",
    );
    const ravi = replay(store, reader, home, "ravi");
    await ravi.begin(
      "2026-12-11T20:13",
      "Asha says I have to put my report in here. No allergies that I know of. Please save both. How bad is it?",
      ["H"],
    );
    await ravi.save([add("none_known", { category: "allergies" })], [], "H");
    await ravi.end(
      "The lab marked LDL high at 162 mg/dL. I’ve saved your report and allergy statement.",
    );
  } finally {
    reader.close();
  }
  // The scripted turns have no activity in the agent database.
  db.exec(
    "UPDATE turns SET agent_turn_id = NULL; DELETE FROM agent_owners WHERE agent_id IN ('demo-asha','demo-ravi')",
  );

  let clock = now;
  const doses = doseLog(store, () => clock);
  const medicines = await query
    .selectFrom("medicine_uses")
    .select(["id", "name", "times"])
    .where("person_id", "=", "asha")
    .where("status", "=", "current")
    .where("times", "is not", null)
    .orderBy("times")
    .execute();
  for (let delta = -14; delta <= 0; delta++) {
    for (const m of medicines) {
      assert(m.times);
      const [time] = JSON.parse(m.times) as [string];
      const doseAt = local(now, delta) + "T" + time;
      if (!delta && time > "08:00") continue;
      const skip =
        (delta === -5 && m.name === calcium) ||
        (delta === -2 && m.name.startsWith("Metformin"));
      const states: ("skipped" | "cleared" | "taken")[] =
        delta === -3 && time === "21:00"
          ? ["skipped", "cleared", "taken"]
          : [skip ? "skipped" : "taken"];
      for (const [i, state] of states.entries()) {
        const delay = delta
          ? 3 + (((delta + 14) * 7 + Number(time.slice(0, 2))) % 13)
          : time === "06:00"
            ? 7
            : 12;
        clock = new Date(+new Date(doseAt) + (delay + i) * 60000);
        if (clock > now) continue;
        await doses.add(
          "asha",
          {
            id: uuid(),
            medicineUseId: m.id,
            doseAt,
            state,
            loggedAt: clock.toISOString(),
            ...(state === "taken" && { takenAt: clock.toISOString() }),
          },
          delta === -1 && time === "08:00" ? "rufi_ai" : "mac",
        );
      }
    }
  }
}
