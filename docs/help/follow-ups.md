# Follow-ups

A follow-up is something to come back to, such as a recheck or a question for your doctor. You save one in the chat. Rufi shows it on the **Follow-ups** page and in **Needs you** on Focus. While the Rufi app is open, it also tells you on your Mac when one comes due. This page says how to save one, when it is due, and what the notices on your Mac show.

## Save a follow-up

Tell the AI in the chat, for example "Remind me to recheck my HbA1c in December". The AI says what it would save and asks; it saves only after you say yes, as for every change (see [Changing your health record](chat.md#changing-your-health-record)).

When a document or your words suggest one, for example a report that says "Repeat HbA1c in 3 months", the AI suggests a follow-up and its month, and asks. It saves nothing until you say yes. A plain "yes" is enough: you don't need to say the date again.

A follow-up from a visit, such as "Repeat CBC after 8 weeks" on a prescription, has the visit as its source, and shows under **Linked** on the visit (see [A visit](record.md#a-visit)). The next visit itself is a follow-up too, until it happens.

The date stays as you gave it:

- "December" is the month of December: due all of December. Rufi never makes it into a day.
- "In 3 months" becomes a month, counted from the day you said it or the report's date. The AI says which month when it asks.
- "On 3 December at 14:30" is that day, from that time.
- "At the next visit" has no date. Bring it up at your next visit.
- With no time at all, it has no date.

Everything else also starts in the chat:

- **Done:** say so, for example "I did the recheck, it was 6.5". The AI saves the new result, then marks the follow-up done with what came of it, linked to that result. It asks once for both.
- **Not needed:** say so. The AI marks it dropped, with the reason.
- **A new date:** say it. The follow-up is due on the new date, and Rufi tells you again then.

On the Follow-ups page, **Ask Rufi** on a row puts that follow-up in the chat's box, so you can say what to change. You stay on the page; click the chat bar to write and send.

## When a follow-up is due

| Its date               | Due                        | Overdue from      |
| ---------------------- | -------------------------- | ----------------- |
| A year: 2026           | all of 2026                | 1 January 2027    |
| A month: December 2026 | all of December            | 1 January 2027    |
| A day: 3 December 2026 | all of 3 December          | 4 December, 00:00 |
| A day and a time       | from that time to midnight | the next day      |
| At the next visit      | never                      | never             |
| No date                | never                      | never             |

Rufi uses your Mac's date and time. Before it is due, a follow-up is **coming up** when it is due in the next 30 days, and **later** after that.

## The Follow-ups page

In the sidebar, click **Follow-ups**. The number next to it is how many follow-ups are open. With none yet, the page says **Nothing to come back to yet. When a report or you mention a recheck, Rufi offers to add it here.** Otherwise it lists them in groups, in this order:

1. **Overdue**, for example "Overdue · was due Sep 2026".
2. **Due now**, for example "Due this month" or "Due today at 14:30".
3. **Coming up:** due in the next 30 days, for example "Due tomorrow" or "Due 3 Nov 2026".
4. **Later.**
5. **At the next visit.**
6. **No date.**
7. **Done** and **Dropped**, with what came of each.

Click a follow-up to open it beside the list: when it is due, what came of it, its proof and its history. One about a record shows that record under **About**, for example "HbA1c 6.8 % · 12 Aug 2026". Click it to open the record where it is now: a lab result on Labs, a measurement on Vitals, and a visit on Visits. If the lab amended that result since, the line keeps the value the follow-up was about and adds what it was amended to ("· amended to 4.6 mIU/L"), and the link opens the current result, which shows the earlier value under **Replaces**.

The page shows the new day by itself: when it is open over midnight, it changes within a minute, and when you come back to its window, it reads again at once.

## Needs you

**Needs you** shows follow-ups that are due or overdue. **Coming up** puts follow-ups and planned visits in date order for the next 30 days. Open a visit to see the appointment. A question to ask at the next visit stays a follow-up, even if you have no appointment yet.

For a visit with a specific day, the Mac shows a notice the first time it checks that day, even if the appointment is later. A month or year alone gives no notice. Open the notice to go to Visits. If the date changes, Rufi can remind you again on the new date. Visits never become overdue.

## Notices on your Mac

When a follow-up becomes due, and again when it becomes overdue, the Rufi app shows a notice on your Mac. Click it to open that person's Follow-ups.

A notice shows only Rufi and a count, for example:

- **Rufi** · 1 follow-up is due
- **Rufi** · 2 follow-ups are overdue
- **Rufi** · 1 follow-up is due, 2 are overdue

It never shows a name or what the follow-up is, so nothing about your health shows on the lock screen. The details are in Rufi. When Rufi has more than one person, each person's follow-ups have their own notice, also without a name.

How notices work:

- The app checks as Rufi starts, then every minute, and when your Mac wakes. A follow-up that becomes due at midnight shows within a minute, or when the Mac wakes.
- Each follow-up gets one notice when it becomes due and one when it becomes overdue, never more, also after Rufi starts again. If Rufi wasn't running on the day, you get one notice when it starts: "overdue" only, if the day has passed.
- A follow-up that is done or dropped before its day never gets a notice. A follow-up you reopen with the same date doesn't get its notices again; Needs you shows it.
- When you change the date, the follow-up gets new notices for the new date.
- The first time, macOS asks whether Rufi may show notifications. To turn them off, or to hide them on the lock screen, open **System Settings** › **Notifications** › **Rufi**.

When you don't get a notice:

- **Rufi isn't running:** the app tells you when it starts again.
- **Notifications are off, or a Focus is on:** the notice doesn't show, and Rufi doesn't try again. Needs you shows the follow-up, and Today the medicine's times.
- **Rufi runs in a browser only** (`pnpm start`), or the app opened on a Rufi that you started in the terminal: there are no notices. The pages show everything.
- **Rufi stopped at the moment it told you** (for example, it crashed): that notice is lost. Needs you shows the follow-up, and the overdue notice still comes.
- **You restored an older backup:** a notice you already had can show again (see [Backups and export](backups-and-export.md#restore-a-backup)).

### Medicine reminders

A medicine with reminders on gets a notice at each of its times, on the Mac when that person's reminders ring on the **Mac** or **Both** (see [Reminders](record.md#reminders)), and on their iPhone at **iPhone** or **Both** (see [Medicine reminders on the iPhone](iphone.md#medicine-reminders-on-the-iphone)). Follow-up notices are on the Mac only. What it shows is the person's choice there; at **How many**, the start:

- **Rufi** · 1 medicine at 21:00
- **Rufi** · 2 medicines at 08:00

At **Just the time** it says "Medicines at 21:00". Only at **Which ones** does it name the medicines, each with its strength and amount, under "21:00 · 2 medicines". It never names the person. Click it to open that person's Medicines page at **Today**. A notice only tells you it's time to check your medicine in Rufi: follow your directions.

- Each dose gets one notice, also after Rufi starts again. A new course's first dose gets one too.
- If Rufi wasn't running or your Mac slept at that time, the notice comes when Rufi is back, if that is within an hour of the dose; later than that, none comes, and the next dose has its own. Today still lists the time.
- After a course's last dose, and as soon as you stop, pause or remove a medicine, or turn its reminders off, no more notices come for it.
- If you move a time to earlier today, or turn reminders off and on again within an hour of a dose, that dose's notice can show at once.
- Reminders need the Rufi app open: after your Mac restarts, open Rufi again.
