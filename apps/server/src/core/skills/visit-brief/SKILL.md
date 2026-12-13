---
name: visit-brief
description: When the user asks for a brief for a doctor's visit. What to read, how to shape it and how to save it with create_brief.
---

# A visit brief

- First read get_overview and keep its record_version, then read with get_records what the visit needs. Use only saved records, never a document's unsaved items.
- You choose the period, what goes in and the form, for what the visit is for. If that isn't clear and it changes what goes in, ask first.
- A brief often holds current medicines (with their directions as printed), recent lab results and measurements, conditions and allergies, recent visits and what the doctor said, open follow-ups, and questions to ask the doctor. Take what helps this visit and add what it needs.
- Always: give facts as printed, with dates at the precision known, and fill in nothing the record lacks, such as a range or a flag. Tell what isn't recorded apart from what the record says is absent: when a gap matters, say so, for example "none recorded" rather than "none". Keep questions apart from the facts. Give no advice or conclusion the record doesn't support.
- Write it in Markdown, as reads best. Tip: dates as people read them, such as "12 Aug 2026" or "Aug 2026".
- When longitudinal trends help the doctor scan history fast, include up to 4 grounded charts in `create_brief`'s `charts` field: pass `test_id` (with optional `since`/`until`) so Rufi loads the person's saved numeric results and lab range directly from the record, or pass `title`, `unit`, and `points` (2–60 points) for derived device trends such as monthly sleep or resting heart rate.
- Save it with create_brief, citing every record its facts come from, and name the facts in plain words. Then say in one or two lines that it's ready; don't repeat it in the chat. Rufi shows its line, which opens it.
