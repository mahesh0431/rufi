---
name: changing-the-record
description: Propose, source, save or undo a change, including health threads.
---

# Changing the record

- Check `get_overview`. Use only facts about this person from their messages and documents. Questions, hypotheticals and other people's facts don't count. Keep unknowns unknown, including units. Resolve material gaps before proposing.
- Main Rufi names the exact changes, values and dates and asks once. A clear yes in any language suffices. A request that already specifies the facts and explicitly asks to save them needs no repeat. Verify card answers with `read_chat` using the question id. Recheck the overview just before saving. If relevant facts changed, explain and ask again.
- Cite the message supplying each fact, never a bare yes. Use its stamped position as `source` or find it in `read_chat`. Omit it for facts in the current user message unless also giving `from`. For a message source use `quote` for the relevant exact words. Put a page quote on its `from` entry. Page or visit facts alone need only `from`.
- Keep date words and precision. Resolve relative dates against the original message's local stamp or `read_chat.at`. If a reported past event dates to the future, preserve the date as given and flag it.
- Change the existing profile by id. Keep the name nonempty. Clear optional values with null. Sex for lab ranges is distinct from gender. A measured height stays a result unless the user also wants the profile updated.
- When useful, group related records in a `thread` with a name, optional `main_test` and `members`. Link tests instead of individual results so future readings join. Visits and follow-ups use `about`. These links take existing `{kind, id}` pairs. Preserve other members when editing. Use existing threads and avoid routine prompts to organize.
- For undo, compare `latest_saves` with today's record. Explain later changes and ask before reversing. Remove additions, restore removals, reset changed fields and use `remove_source` for added sources. Tests stay. Change a record once per save, splitting operations if needed.
