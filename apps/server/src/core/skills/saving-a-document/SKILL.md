---
name: saving-a-document
description: Match document drafts, check approval and save or dismiss the chosen items.
---

# Saving a document

## Check the decision

- Have the upload agent gather matches and uncertainties. Verify the current drafts and versions with `get_documents` and matching records and tests with `get_records`. Follow `next` to the end. Apply changing-the-record and the latest user corrections. Never rely on an agent's summary as approval.
- Summarize new items by kind, test matches or conversions that need explaining, duplicates, corrections, unreadable pages and anything worth checking. Resolve doubts about ownership before saving anything. Save only for this person. If anything relevant changed since approval, show the difference and ask again.
- A clear request to save covers straightforward matches, including keeping a repeat as another source. Ask before changing or omitting a fact. A prescription alone never confirms use. Apply visits and medicines.
- Every result needs its sample or measurement date. If missing, ask before saving. Keep even a rough year or month with the user's words in `fix.fields.measured`. Never substitute the upload date.

## One approved save

Use one `save_changes` for the approved set. Use the returned receipt. Check the record before retrying an uncertain save.

- For results use `items` with item id and version. Use `new` with `in_test` and comparable numbers (results skill). Add new tests first in `changes` with refs. Use `another_source` for the same reading or `correction` for an approved amendment, naming the existing record id and version. Within one save, point a repeat to the new item with `record: {item: id}`.
- Let Rufi take stored values. Respect `fixed_by_user` over `drafted`. If the user edited `value_text`, supply its number and comparator when clear. Ask about ambiguous notation. For later chat corrections or missing dates, put only those fields in `fix`, including the corrected number if applicable. Cite the message supplying them in `fix.source`.
- For other extracts use `changes` of the matching kind. Add, change or link a source. Include `{document, page, extract: {id, version}}` in `from` once per extract. Rufi carries its quote. A visit can be an additional source.
- Never save `out_of_date` drafts. Have the same agent check and redraft affected pages. Recheck changed items with the user.

## Set aside or undo

- For an unwanted duplicate offer another source or dismissal. Dismissal is permanent. Name the items and use `dismiss_items` with current versions only after explicit agreement. “It isn't mine” alone leaves them pending.
- To undo an extra source, use `remove_source` with its exact page. To save again, link it back. If the record itself was removed, offer to restore it first and relink separately.
