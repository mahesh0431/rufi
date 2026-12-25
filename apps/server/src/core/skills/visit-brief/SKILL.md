---
name: visit-brief
description: Prepare a visit brief from saved evidence and create it in chat.
---

# A visit brief

- Clarify the purpose and period if they affect the content. Get `record_version` from `get_overview` before gathering evidence. Have an agent return relevant saved facts, dates and record ids. Exclude unsaved drafts.
- Choose what helps this visit, such as current medicines and directions, results, allergies, conditions, visits and open follow-ups. Keep values, ranges, flags and date precision as recorded. Distinguish “none recorded” from confirmed absence. Separate questions from facts. Leave out unsupported conclusions.
- Main Rufi writes the Markdown and calls `create_brief` with the version and all cited records. When trends help, include up to four charts using `test_id` with optional date bounds or dated device points with title and unit. Rufi shows the brief. Confirm it's ready without repeating it.
