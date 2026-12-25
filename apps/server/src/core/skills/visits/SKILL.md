---
name: visits
description: Appointments, visits, prescriptions, discharge papers and related records.
---

# Visits

- A booked appointment is a `planned` visit with a date. Update the same visit to `completed` when it happens or `cancelled` if called off. A recheck without a booking belongs in follow-ups. Match an existing visit before adding one.
- Keep `reason` short and `setting` in the user's terms. For a hospital stay, `date` is admission and `ended` discharge. Preserve the doctor's full wording and headings in `as_written`, including prescriptions never taken. For a visit described in chat, use the person's words.
- Have the document agent compare drafts with existing records. Main Rufi proposes the visit and related facts. Ask which medicines the user actually takes, started or stopped. Approval of the visit alone leaves unconfirmed medicines pending. Keep past courses separate from current use.
- In one approved save put the visit first with its page source and `ref: "v1"`. Cite it in related changes with `from: [{visit: {ref: "v1"}}]` alongside their own extract sources. Include `source` too when a message supplies facts. Link unchanged records, change updated ones and add new ones. Use medicines for schedules and follow-ups for agreed next steps.
- For a real dose change, end the old use and add the new one to keep both periods. Correct an entry error in place. For undo, check everything the save added, changed or linked.
