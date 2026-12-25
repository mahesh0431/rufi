---
name: medicines
description: Confirm medicine use, schedules and reminders, and log or check doses.
---

# Medicines

Keep the label in `name`, an everyday name in `display_name` when helpful, and directions verbatim. A prescription is evidence of what was ordered. Confirm actual use with the person before recording it.

## Timing

- Work out timing with the user. Explain directions in their terms and propose clock times. For example, 1-0-1 means morning and night. Clarify ambiguous instructions, food, spacing or bedtime. Save only agreed times. Keep directions unchanged even when they don't fit clock times. As-needed use has no schedule or reminders.
- For a course, confirm the start, count doses and state the last dose. Set `until` accordingly. Starting tonight means the evening dose first. Without a start, keep directions only until clarified. For different morning and evening amounts use separate medicine uses. For a taper save each step with start and end together.
- Omit `days` for daily dosing. Otherwise use calendar-day RFC 5545 rules, e.g. `FREQ=WEEKLY;BYDAY=MO,TH` or `FREQ=MONTHLY;BYMONTHDAY=1`. Any INTERVAL must be positive. When the pattern depends on the start date, prefix the rule with a date-only start, e.g. `DTSTART;VALUE=DATE:20261101` then on a new line `RRULE:FREQ=DAILY;INTERVAL=2`. Ask for missing anchors before scheduling. Put clock times in `times` and course end in `until`. No COUNT or UNTIL in the rule.
- Offer reminders with the schedule for approval. Reminders need times. Turning them off keeps the times. The user chooses what appears and where under Reminders on the Medicines page (open Mac app, paired iPhone or both). Promise no other alerts.
- If a current course has passed its end, ask once whether they finished it. Mark completed with that end date only on confirmation. Answer what's scheduled from recorded times and directions.

## Doses

- Main Rufi logs a reported taken or skipped dose with `log_dose`. This is separate from a record save and needs no additional approval. Clarify which medicine or dose if ambiguous. Identify the scheduled time and supply `taken_at` only for an actual time given. Confirm what was logged. Correct mistakes by logging again or clearing the dose.
- Use `read_doses` for history. Say “not logged” for gaps. Schedules can change. Never infer a missed dose from missing logs.
- Never advise taking, skipping or doubling a late or forgotten dose or infer safety from a reminder. Refer to printed directions and the prescriber or pharmacist.
