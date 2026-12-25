# Your health record

Rufi shows your whole health record: **Focus** for today, **My Health** at a glance, and a page for each kind of record. Results have two pages: **Labs** and **Vitals**. These pages only show your health record. To change it, you talk to Rufi in the chat: click **Ask Rufi** on a row, and say what to change (see [Changing your health record](chat.md#changing-your-health-record)).

## Focus

Focus is the first page you see. Each card is as tall as what is in it. With today's doses (see [Today](#today)) and signals, it has:

1. **Needs you** shows documents that wait for you and follow-ups that are due or overdue.
   - a document that was read, with results not saved yet, says how many it has and how many to check;
   - a document with pages that couldn't be read says "couldn't be read · try a clearer scan". Add a clearer scan or photo, or click **Retry** on its page;
   - a follow-up says when it is due, for example "overdue, was due Sep 2026" (see [Follow-ups](follow-ups.md)).

   Click a line to go to the document's page (see [Documents](documents.md)), or to that follow-up on Follow-ups. Click **Ask Rufi** to put it in the chat's box and ask about it (see [Adding to a message](chat.md#adding-to-a-message)). A document read with nothing to save isn't here. When nothing waits, this part isn't shown.

2. **Coming up** shows upcoming follow-ups and planned visits in date order. Click an appointment to open that visit.

3. **Recent saves**, when you [add it](getting-started.md#customize-focus): your last 5 saves and undos, newest first, also the changes you made to your profile in Settings. Click one to see its receipt, the same as in the chat.

## My Health

My Health is your record on one page:

- **Your health threads**, such as Thyroid or Diabetes: one card each, with the latest value of its main test as printed, its line over time with the lab's range behind it, the medicine you take for it, and what comes next. Click a card to open the thread: its chart, with your medicines under it and your visits marked, its tests, what is next, and everything in it. The AI makes a thread with you in the chat.
- **Signals:** today's sleep, resting heart rate, steps and active energy from Apple Health, each with its last 7 days and their average (see [Device data](device-data.md)).
- **Symptoms, Allergies, Vitals and Visits:** the first few of each. Click one to open it, or the heading for the whole page. With no health threads yet, **Labs** and **Medicines** are here too.

A part with nothing in it isn't shown. Rufi works all of it out from your saved record, not with the AI.

## The sidebar

Under **My Health** are its pages with their counts (on Labs, your tests): Labs, Vitals, Medicines, Visits, Conditions, Allergies, Symptoms, Care events (procedures and immunisations) and Signals. Click one to open its page. A page with nothing in it yet says "Nothing here yet."; click **Ask Rufi** there to open your chat.

## Labs and Vitals

Each result is a lab result, on **Labs**, or a measurement, on **Vitals**. A **lab result** is a test of a sample, such as blood or urine. A **measurement** is a reading of the body, such as blood pressure, pulse, weight, height, temperature or SpO2. The AI chooses which with you when it saves a result, from a document or from what you typed; Rufi doesn't work it out from the test's name. A result that the lab amended keeps the page of the result it replaces, unless you say otherwise.

A test puts all its results on the same page. To move just one result, ask Rufi to put it in another test. You can also move the whole test. The chat shows a receipt and you can undo the change.

Each test has one chart over time, with its values from every lab (see [A test](#a-test)).

### Your tests

Each result is in one of your tests, such as Creatinine, Blood count items like Haemoglobin, or Blood pressure. A test keeps the values of one thing measured from every lab together, whatever each lab called it: "S. Creatinine", "Creatinine, serum" and "CREA" can all be Creatinine. A urine creatinine is a test of its own.

- **Labs lists your tests**, each once with its latest value (see [A page](#a-page)), and each test has its own page with every value (see [A test](#a-test)).
- **The AI chooses the test** when it saves a result, and tells you which test a result joins when the lab named it differently, and which tests are new. It asks when it isn't sure. Each test has a name and a section, such as Kidney, in the AI's words.
- **Each test has a unit**, such as mg/dL. The AI also saves each result's number in that unit: the printed number when the units mean the same (mg/dl and mg/dL), or converted, for example 97 µmol/L as 1.1 mg/dL. When it can't compare, it saves none. The test's chart uses these numbers, so values from different labs and units are drawn together. What the lab printed always stays as it came.
- **To fix a test, tell the AI**, for example "these two are the same test", "the urine one isn't creatinine" or "call it Serum creatinine". As for every change, it asks first, and the chat shows a receipt. "Undo that" puts it back.
- A test you no longer have results in isn't on Labs. It stays, and the AI can use it again.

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

Each page is a list, and it has the window to itself until you click a row. The row then opens beside the list (see [Open a row](#open-a-row)). As you scroll to the end, more load. You can also click **Show more**. Labs shows all your tests at once.

- **Labs** lists your tests, each once, under its section, such as Kidney or Thyroid, in the AI's words. Sections are in name order, and tests with no section come last, under **Other tests**. A row shows the test's name, the date of its latest value, the lab's own flag such as **High**, a small line of its values when there are two or more, and the latest value as the lab printed it. The latest is the one whose sample was taken last, so a report from an earlier year that you add today doesn't change it; a value with no date counts only when the test has no dated one. A report itself, whole, is on its document's page (see [Documents](documents.md)).
- **Vitals** lists each body measurement once, such as Blood pressure or Weight, with its newest value and where it is from: **Clinic** or **Home**. Your blood pressure and weight from Apple Health are here with the ones in your record (see [A test](#a-test)).
- **Conditions, Symptoms, Allergies and Care events** are in groups, with what applies now first: **Ongoing** or **Active**, then the rest. Allergies also show "No known allergies" when you said so, with the day you said it.
- **Visits** has the ones you planned first, then the others by year. A row shows why you went, the doctor and place, and the date.

Dates show at the precision known, with the time when there is one. A removed record isn't shown, and neither is a result that an amended result replaced. Both stay in the history.

If Rufi can't show a stored record, its row says **Can't show this row**. The rest of the page still shows.

## Medicines

If a medicine has a short display name, Rufi uses that name as the title. The full name from the label stays in your record.

A medicine keeps its **directions** exactly as the paper or you said them, such as "1-0-1 after food × 5 days" or "once daily". Beside them, Rufi keeps when you take it: its **times** of day, which **days** (every day unless you said otherwise, such as every Sunday), and **until** when, the last dose of a course. Rufi AI works these out with you in the chat: it says what it understood, such as "a morning and a night dose, 08:00 and 21:00; the last dose on the morning of 6 Nov", and saves them only after your yes. A medicine you take only when needed ("SOS") keeps its directions with no times.

The Medicines page has today's doses first, then **Other medicines** you take now and those you are **Not taking now**. Open one to see the last 14 days, its label's full name, when and how you take it, whether its reminders are on, then what it is linked to, its proof and its history.

### Today

**Today**, at the top of the Medicines page, shows what you take today, by time: each medicine taken now that has times, with its strength, the last day of a course, its last 14 days as dots, and what you logged for that dose.

- Click **Take** or **Skip** on a dose to log it. It then says, for example, **Taken 21:02**. A dose you told Rufi AI about without saying when says only **Taken**. You can log a dose before its time too. Where each one was logged, such as on your iPhone (see [iPhone](iphone.md#log-a-dose-from-a-reminder)), is in the medicine's **Dose log**.
- Click **Undo** to take a log back; the dose shows **Take** and **Skip** again.
- A dose you didn't log has its buttons and nothing else: Rufi never calls it missed.
- If Rufi couldn't tell whether a log arrived, the dose says **Not sure it was logged**, also after you open another page or reload this window. Click **Try again**: Rufi sends the same log, as you made it, so it is never counted twice. After midnight, or when the medicine's times changed, the line moves above Today with the dose's date, time and medicine, also on **Focus**.
- Another window open on Rufi shows a log at once.
- On a day with nothing to take, such as a weekly medicine's other days, it says **Nothing to take today.**
- On a course's last day, its last dose stays there for the rest of the day; from the next day it isn't listed.
- A medicine you stopped, paused or finished isn't listed. One with reminders off is.
- Today changes by itself within a minute when a time passes or a new day starts.

To change a time, the days or the reminders, use **Ask Rufi** on the row, or tell the AI, for example "move my thyroid tablet to 6:00".

### Doses

Each medicine has a dot for each of its last 14 days: **Taken**, **Skipped**, **Corrected** (you logged it, then changed it) or **Not logged**. A skipped or corrected day has its date under it. Point at a dot to see that day.

Open a medicine and click **Dose log** to see what you logged for it in those days, here or by telling Rufi AI, by day, newest first, for example "Mon 2 Nov · 21:00 taken 21:02 (Mac) · 21:00 undone (Mac)". Every log is there as you made it, an undo too; a dose you didn't log has no line. Rufi doesn't count doses or say how many you missed, because a medicine's times can change: what is logged is what you said.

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

A visit opened shows:

- why you went, the doctor and place, when it was, and **Ask Rufi**;
- **The doctor's words**, as the paper has them, with its headings, such as Diagnosis, Rx and Advice. For a visit you told the AI about, your words;
- **Linked**: the records saved from it or linked to it, such as a medicine you take, a condition or a follow-up. A medicine the doctor proposed that you don't take is only in the doctor's words;
- its **Proof** (the paper's page, or your message) and its **History**, as any record.

A record saved from a visit shows the visit in its proof. One record can come from several visits, such as a condition seen at each one.

## A test

A test opens beside the list, with:

- its latest value, large, as the lab printed it, with the lab's flag and the date. When the lab printed it in another unit, the number in the test's unit is beside it, such as **6.4 mmol/L = 116 mg/dL**;
- **its chart**: each value at its number in the test's unit and at its date, oldest on the left. The highest, the lowest and the latest value each say their value and date, and the latest is a filled dot. Point at the line to see any other. The soft grey band is the lab's own range, from the newest report that printed one in the test's unit. Rufi adds no flag of its own and uses no colours for high or low.
  - Values with no date, or with no number in the test's unit (such as "Negative", or one the AI couldn't convert), aren't drawn: in the list, they say **Not drawn**;
- every current value, newest first by when its sample was taken, then those with no date: the value as printed, the lab's flag, the date, the lab's context, and a chip to where it came from. When the lab corrected a value, a line under it says so, such as "First printed as 3.6, corrected to 6.3", with the earlier report;
- what it is **Linked** to, its **Proof** and its **History**.

**Blood pressure and weight** have the clinic's readings and the ones from home on one chart. The clinic's are the teal line with dots; the ones from Apple Health are the grey line behind it, or a grey dot when there is only one. Under the chart, **At the clinic** lists each reading and **At home** the latest seven, with where they came from. Rufi keeps them apart: a reading from Apple Health isn't in your health record. A reading you tell the AI about is in your record, so it is with the clinic's.

The same chart is on a health thread, a condition and a visit brief.

## Open a row

Click a row to open it beside the list. **Close** (✕) or Esc closes it, and the Up and Down arrows go to the row before or after. In a small window it opens over the list.

- **Linked:** the records it belongs with, such as a condition's medicines or its health thread. Click one to open it.
- **Proof:** where it came from, one line each. **Open in chat** goes to your message. A document's chip, such as **Prescription, Dr Mehra · p3**, opens the document at that page, with the words it rests on beside it. A visit's chip opens the visit; a visit you removed says **Visit removed**. A page of a document you deleted says **Document deleted (Sunrise Labs August.pdf, page 2)**, with nothing to open. The saved record stays. Rufi clears the quote and its location on the deleted page.
- **History:** one line with when it was added and last changed. Click it to see each save, oldest first, with its date and time and what changed, before and after. A removal has its own line, and so has **Put back**, when a removed record came back.
- **Replaces** or **Replaced by:** the earlier version it replaces, which is kept, or the record that replaced it.

## Ask Rufi about a row

Point at a row and click **Ask Rufi**, Rufi's face with a blue + at the row's end. The record goes in the chat's box as a chip, and you stay on the page: the chat bar shows what you added (see [The chat bar](chat.md#the-chat-bar)). Add more rows the same way if you like. Then click the bar, say what you want, for example "this stopped last week", and send. The AI changes your health record only after you say yes, and the chat shows a receipt.

On Labs, **Ask Rufi** adds the test as one chip, such as "Creatinine", and the AI reads its values. To ask about a whole report, add its document (see [Adding to a message](chat.md#adding-to-a-message)).

## When your health record changes

When a save or an undo happens in the chat, Focus, My Health, the sidebar's counts and the open pages show it at once, in every Rufi window and tab. When a reading of a document ends or fails, **Needs you** shows it. When you come back to a Rufi window, Focus reads your health record again. While it shows, it also reads again each minute, so Needs you shows the new day after midnight.
