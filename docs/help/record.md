# Your health record

Rufi shows your whole health record: Overview at a glance, and a page for each kind of record. Results have two pages: **Lab results** and **Measurements**. These pages only show your health record. To change it, you talk to Rufi in the chat: click **Ask Rufi** on a row, and say what to change (see [Changing your health record](chat.md#changing-your-health-record)).

## Overview

Overview is the first page you see. It has two parts, in this order:

1. **Needs you** shows documents that wait for you and follow-ups that are due or overdue.
   - a document that was read, with results not saved yet, says how many it has and how many to check;
   - a document with pages that couldn't be read says "couldn't be read · try a clearer scan". Add a clearer scan or photo, or click **Retry** on its page;
   - a follow-up says when it is due, for example "overdue, was due Sep 2026" (see [Follow-ups](follow-ups.md)).

   Click **Open** to go to the document's page (see [Documents](documents.md)), or to that follow-up on Follow-ups. Click **Ask Rufi** to put it in the chat's box and ask about it (see [Adding to a message](chat.md#adding-to-a-message)). A document read with nothing to save isn't here. When nothing waits, this part isn't shown.

2. **Coming up** shows upcoming follow-ups and planned visits in date order. Click an appointment to open that visit.

3. **Recent changes:** your last 5 saves and undos, newest first, also the changes you made to your profile in Settings. Click one to see its receipt, the same as in the chat.

## My Health

My Health has a tile for each page of your health record, also for a page with nothing in it. A tile shows how many records the page has, when it has any, and a short line. Click a tile to open its page.

Rufi works out the tiles from your saved health record, not with the AI. The line says:

| Tile                  | What its line says                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Labs                  | How many tests, and the latest date                                                                                                                                            |
| Measurements          | What was measured last, and the date                                                                                                                                           |
| Medicines             | How many are active, or how many are in your history when none is, and today's doses taken                                                                                     |
| Conditions            | How many are ongoing, or how many are recorded when none is                                                                                                                    |
| Allergies             | How many are active, **None known** with the date when you said so, or **None recorded**, which means only that none is saved. For the names of your allergies, click the tile |
| Visits                | How many, and the latest date                                                                                                                                                  |
| Symptoms, Care events | How many entries, and the latest date                                                                                                                                          |

On your iPhone some of these lines are shorter, such as only the latest date.

A stopped medicine is still in your health record: its tile's count includes it, and its page shows it.

## The sidebar

Under **Overview**, **Health record** lists its pages with their counts (on Lab results, your tests): Lab results, Measurements, Medicines, Visits, Conditions, Allergies, Symptoms and Care events (procedures and immunisations). Click one to open its page. A page with nothing in it yet shows Rufi and "Nothing here yet."; click **Ask Rufi** there to open your chat.

## Lab results and Measurements

Each result is a lab result or a measurement. A **lab result** is a test of a sample, such as blood or urine. A **measurement** is a reading of the body, such as blood pressure, pulse, weight, height, temperature or SpO2. The AI chooses which with you when it saves a result, from a document or from what you typed; Rufi doesn't work it out from the test's name. A result that the lab amended keeps the page of the result it replaces, unless you say otherwise.

A test puts all its results on the same page. To move just one result, ask Rufi to put it in another test. You can also move the whole test. The chat shows a receipt and you can undo the change.

Each test has one chart over time, with its values from every lab (see [A test](#a-test)).

### Your tests

Each result is in one of your tests, such as Creatinine, Blood count items like Haemoglobin, or Blood pressure. A test keeps the values of one thing measured from every lab together, whatever each lab called it: "S. Creatinine", "Creatinine, serum" and "CREA" can all be Creatinine. A urine creatinine is a test of its own.

- **Lab results lists your tests**, each once with its latest value (see [A page](#a-page)), and each test has its own page with every value (see [A test](#a-test)).
- **The AI chooses the test** when it saves a result, and tells you which test a result joins when the lab named it differently, and which tests are new. It asks when it isn't sure. Each test has a name and a section, such as Kidney, in the AI's words.
- **Each test has a unit**, such as mg/dL. The AI also saves each result's number in that unit: the printed number when the units mean the same (mg/dl and mg/dL), or converted, for example 97 µmol/L as 1.1 mg/dL. When it can't compare, it saves none. The test's chart uses these numbers, so values from different labs and units are drawn together. What the lab printed always stays as it came.
- **To fix a test, tell the AI**, for example "these two are the same test", "the urine one isn't creatinine" or "call it Serum creatinine". As for every change, it asks first, and the chat shows a receipt. "Undo that" puts it back.
- A test you no longer have results in isn't on Lab results. It stays, and the AI can use it again.

An old link to a result opens it on its page now.

## Your profile

Your health record keeps a short profile of you: your name, your birth date, your sex for lab ranges, your blood group and your height. Each one but your name is **Not set** until you give it, and blood group and height can stay empty.

- **Name** is what Rufi calls you, as in the sidebar. You can change it, but not leave it empty.
- **Birth date** can be a year, a month and year, or a full date: give only what you want to share. Rufi keeps it with your words, such as "March 1990", and works out your age from it. A year alone leaves your age one year open.
- **Sex for lab ranges** is Female or Male. It is only for choosing lab ranges, such as for haemoglobin or ferritin, which differ for women and men. It isn't a question about gender.
- **Blood group** is A+, A−, B+, B−, AB+, AB−, O+ or O−.
- **Height** is a number and its unit, cm or in, as you give it. It is your profile's own value: a height on a report or in your measurements stays a measurement, and changes nothing here.

Click your name at the top of the sidebar to open your profile in [Settings › General](rufi:/settings/general). **About you** has its fields.

You can change your profile in two places:

- **In Settings › General › About you.**
- **In the chat:** tell the AI, for example "I was born in March 1990" or "my blood group is B+". As for every change, it asks first, and the chat shows a receipt.

In Settings, a field saves on its own once it is complete: a choice when you choose it, a birth date or a height when you leave it, or when you close Settings. Only that field is saved. Empty a birth date, a blood group or a height to clear it. If a change can't be saved, what you entered or chose stays, with why and **Retry**, and Settings stays open at it. A change made there is kept in Rufi's save log without posting a chat receipt (and shows in **Recent saves** if you add that block to Focus). The AI sees it too, so "undo my last profile change" in the chat puts the earlier value back, after your yes. Your profile is never removed.

The AI reads your profile with your health record, and uses your age and sex to choose a range when a report prints none (see [Asking about your health record](chat.md#asking-about-your-health-record)).

A data folder from before profiles keeps your name and has every other value **Not set**. The AI asks when it needs one.

## A page

Each page shows the records that are current, newest first. As you scroll to the end, more load. You can also click **Show more**. Lab results shows all your tests at once.

- **Lab results** lists your tests, each once, under its section, such as Kidney or Thyroid, in the AI's words. Sections are in name order, and tests with no section come last, under **Other tests**. A test's row shows its name, how many values it has, and its latest value as the lab printed it. The latest is the one whose sample was taken last, so a report from an earlier year that you add today doesn't change it; a value with no date counts only when the test has no dated one. Click a test's name to open its page (see [A test](#a-test)). A report itself, whole, is on its document's page (see [Documents](documents.md)).
- **Measurements** are grouped by the day they were taken, newest first, with how many there are that day, for example "20 Sep 2026 · 2 measurements". A measurement dated only by month or year has its own group ("Aug 2026"). The measurements of a report, such as the blood pressure from a visit, are here too, under the day each was taken, not with the report's lab results. Measurements with no date come last, under **No date**.
- A result's row shows its value and unit (in one column, so values line up), a small chart of its test's latest values, the lab's range, the lab's note and context, as printed, and its date. The small chart shows only when there are two or more values with a date and a number, and it ends at that row's value. A date shows at the precision known, with its time when there is one. "Amended" means that the lab corrected the result.
- **Other kinds** show one row for each record, newest first by its date: when a medicine started, when a symptom began. Records with no date come last.
- **Allergies** also show "No known allergies" when you said so, with the day you said it.
- **Visits** include planned, completed and cancelled visits. A completed visit can show its doctor and place, why you went, how many records came from it, the kind of visit in your words (for example, Clinic, Dental or Lab visit) and its date; a hospital stay shows from admission to discharge. Click a visit's name to open its page (see [A visit](#a-visit)).

A removed record isn't shown, and neither is a result that an amended result replaced. Both stay in the history.

If Rufi can't show a stored record, its row says **Can't show this row**. The rest of the page still shows.

## Medicines

If a medicine has a short display name, Rufi uses that name as the title. The full name from the label stays in your record.

A medicine keeps its **directions** exactly as the paper or you said them, such as "1-0-1 after food × 5 days" or "once daily". Beside them, Rufi keeps when you take it: its **times** of day, which **days** (every day unless you said otherwise, such as every Sunday), and **until** when, the last dose of a course. Rufi AI works these out with you in the chat: it says what it understood, such as "a morning and a night dose, 08:00 and 21:00; the last dose on the morning of 6 Nov", and saves them only after your yes. A medicine you take only when needed ("SOS") keeps its directions with no times.

The Medicines page lists each medicine with its amount, directions and times. Open one to see **Directions**, **Times**, **Days**, **Until** and **Reminders**, its **Doses**, then its sources and history.

### Today

**Today**, at the top of the Medicines page, shows what you take today, by time: each medicine taken now that has times, with its amount, directions, the last day of a course, whether its reminders are on, and what you logged for that dose. A time already past today is greyed; that means only "earlier today".

- Click **Taken** or **Skipped** on a dose to log it. It then says, for example, **Taken 21:02 · Mac**: when you took it, and where it was logged (**iPhone** for a reminder's **Taken** on your iPhone, see [iPhone](iphone.md#log-a-dose-from-a-reminder)). A dose you told Rufi AI about without saying when says only **Taken · Rufi AI**. You can log a dose before its time too.
- Click **Undo** to take a log back; the dose shows **Taken** and **Skipped** again.
- A dose you didn't log has its buttons and nothing else: Rufi never calls it missed.
- If Rufi couldn't tell whether a log arrived, the dose says **Not sure it was logged**, also after you open another page or reload this window. Click **Try again**: Rufi sends the same log, as you made it, so it is never counted twice. After midnight, or when the medicine's times changed, the line moves above Today with the dose's date, time and medicine, also on **Focus**.
- Another window open on Rufi shows a log at once.
- On a day with nothing to take, such as a weekly medicine's other days, it says **Nothing to take today.**
- On a course's last day, its last dose stays there, greyed, for the rest of the day; from the next day it isn't listed.
- A medicine you stopped, paused or finished isn't listed. One with reminders off is.
- Today changes by itself within a minute when a time passes or a new day starts.

To change a time, the days or the reminders, use **Ask Rufi** on the row, or tell the AI, for example "move my thyroid tablet to 6:00".

### Doses

Open a medicine to see its **Doses**: what you logged for it in the last 14 days, here or by telling Rufi AI, by day, newest first, for example "Mon 2 Nov · 21:00 taken 21:02 (Mac) · 21:00 undone (Mac)". Every log is there as you made it, an undo too; a dose you didn't log has no line. Rufi doesn't count doses or say how many you missed, because a medicine's times can change: what is logged is what you said.

A log is kept as you made it, outside your health record: it has no receipt in the chat, and it never changes or goes away. Undo adds a log; it doesn't remove one. Logs are in your [backups and export](backups-and-export.md) (`dose_log`).

Only doses at a medicine's times can be logged for now; a medicine you take only when needed has none.

### Reminders

With **reminders on** for a medicine, you get a notice at its times (see [Medicine reminders](follow-ups.md#medicine-reminders)). Reminders are off until you ask for them in the chat, for example "remind me". Say "stop reminding me about it" to turn them off; its times stay, and Today still lists it.

**Reminders**, with the bell, at the top of the Medicines page, sets how all of this person's reminders work. A choice is kept as you click it:

- **A reminder shows:** **Just the time** ("Medicines at 21:00"), **How many** ("2 medicines at 21:00"), or **Which ones** ("21:00 · 2 medicines", then each medicine's name, strength and amount). It starts at **How many**.
- **Where reminders ring:** **iPhone**, **Mac** (while the Rufi app is open), or **Both**. It shows only once an iPhone is paired for this person: pairing their first iPhone sets **iPhone**, and with no iPhone paired, reminders ring on the Mac (see [Medicine reminders on the iPhone](iphone.md#medicine-reminders-on-the-iphone)).

### When a course ends

After a course's last dose, its reminders stop by themselves. The medicine stays **Taking now** in your health record until you say otherwise: the next time Rufi AI reads your medicines, it asks whether you finished it, and marks it completed when you say yes. If you stop early, tell the AI ("I stopped the antibiotic"): its reminders stop at once.

## A visit

Save an appointment by telling Rufi the doctor and date. The planned visit can have a reason and no note. After the appointment, ask Rufi to mark that visit as completed and add what the doctor said. If you cancel it, tell Rufi to mark it as cancelled. Only completed visits count towards your latest visit.

A completed visit is one time you saw a doctor: at a clinic, online (a video or phone call), at home, or a stay in hospital. It keeps what the doctor wrote or said, as written, also the medicines you didn't take. You save one in the chat: send its prescription or discharge summary, or tell the AI about the visit (see [A visit's paper](documents.md#a-visits-paper)).

A visit's page shows:

- its doctor, place, setting and date, with **Ask Rufi**;
- **The doctor's words**, as the paper has them, with its headings, such as Diagnosis, Rx and Advice. For a visit you told the AI about, your words;
- **From this visit**: the records saved from it, such as a medicine you take, a condition or a follow-up, each with **Open**. A medicine the doctor proposed that you don't take is only in the doctor's words;
- its **Sources** (the paper's page, or your message) and its **History**, as any record.

A record saved from a visit shows the visit in its sources. One record can come from several visits, such as a condition seen at each one.

## A test

A test's page shows:

- its name, its section and its unit, with **Ask Rufi**;
- **its chart**: each value at its number in the test's unit and at its date, oldest on the left; the newest value is a filled dot, and one value is a single dot. A value from another lab's unit is at the number the AI converted it to, and labelled with it. A blood pressure has two lines: the second number is dashed. The chart fits your values, so a wide range doesn't flatten it.
  - The newest value's range is written at the top right as the lab printed it, with that value's unit and its lab, for example "Lab range 0.5 - 1.0 mg/dl · Lakeview Diagnostics", so it never reads in another unit.
  - A value the lab flagged, such as "High" or "Low", has a ring around it, on the small chart too. Rufi adds no flag of its own and uses no colours for high or low: the lab's flag is in the list, in words.
  - Values with no date, or with no number in the test's unit (such as "Negative", or one the AI couldn't convert), aren't drawn: in the list, they say **Not drawn**;
- every current value, newest first by when its sample was taken, then those with no date: the date, the value and unit as the lab printed them, its name as the lab printed it, the lab (or **Typed in the chat**), the lab's range, and the lab's note and context. When the AI saved the value's number in the test's unit as another number, it shows under the value, for example "97 µmol/L" and "= 1.1 mg/dL";
- **This test**: its own **Sources** and **History**, when it was added, and each time it was renamed or given another section or unit.

Click a value's date to open it in place: its sources, its history and, for an amended result, **Replaces** (see [Open a row](#open-a-row)). A link to a lab result, such as a follow-up's **About**, opens its test's page with that value open.

## Open a row

Click a record's name to open it in place. Click again to close it.

- **Sources:** where it came from. For a document page, click **Open** to go to the document. For a visit, such as **Visit · Dr A. Fictional · Lakeview Family Clinic · 20 Aug 2026**, click **Open** to go to the visit's page; a visit you removed says **Visit removed**. A page of a document you deleted says **Document deleted (Sunrise Labs August.pdf, page 2)**, with nothing to open. The saved result stays. Rufi clears the quote and its location on the deleted page. For something you said in the chat, your words are shown.
- **History:** each save that changed it, oldest first, with its date and time. A change shows what changed, before and after, such as "value 22 → 24". A removal has its own line, and so has **Put back**, when a removed record came back.
- **Replaces** or **Replaced by:** for an amended result, the earlier version it replaces, which is kept. For a replaced result, the result that replaced it.
- For a result, when it was measured and when it entered Rufi. These are two different dates.
- For a measurement, **over time:** its test's chart, as on the test's page (see [A test](#a-test)). Click **Open** to go to the test's page, with every value. A corrected or removed value isn't drawn a second time: it is in that row's history.

## Ask Rufi about a row

Point at a row and click **Ask Rufi**, Rufi's face with a blue + at the row's end. The record goes in the chat's box as a chip, and you stay on the page: the chat bar shows what you added (see [The chat bar](chat.md#the-chat-bar)). Add more rows the same way if you like. Then click the bar, say what you want, for example "this stopped last week", and send. The AI changes your health record only after you say yes, and the chat shows a receipt.

On Lab results and on a test's page, **Ask Rufi** adds the test as one chip, such as "Creatinine", and the AI reads its values. To ask about a whole report, add its document (see [Adding to a message](chat.md#adding-to-a-message)).

## When your health record changes

When a save or an undo happens in the chat, Overview, the sidebar's counts and the open pages show it at once, in every Rufi window and tab. When a reading of a document ends or fails, **Needs you** shows it. When you come back to a Rufi window, Overview reads your health record again. While it shows, it also reads again each minute, so Needs you shows the new day after midnight.
