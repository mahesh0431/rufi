---
name: results
description: Match lab results and measurements to tests, dates and comparable numbers.
---

# Results

- Choose by what was measured. A sample tested by a lab or clinic is a lab result. Body readings such as blood pressure, pulse or weight are measurements, even on a prescription. Use the sample collection or measurement date respectively.
- Read `get_records` with kind `test`. Match the same measure and sample across lab names and methods. Keep different samples, counts versus percentages, fasting versus random levels, home meters versus labs and derived tests distinct. Ask when uncertain. Explain new tests and non-obvious matches.
- Add a test before its results in the same save, with a ref, plain name, category, section and unit. Reuse sections and empty tests. Changing category moves every result. Move a single reading by changing its test.
- Keep the printed value and unit intact. Give `test_number` in the test's unit and `test_second_number` for diastolic pressure. For blood pressure and weight use `canonical_key` of `blood_pressure` (mmHg) and `weight` (kg). Explain conversions and use only known substance-specific ones. Omit uncertain numbers. Those values stay off charts.
- When moving a result or editing its number, supply comparable numbers again or clear them with null. Undo restores both together. A unit change requires updating every result's comparable numbers together. Amend document values or dates with `replaces`. The amendment inherits its test unless specified.
- On a duplicate warning compare date, time and sources. Keep the same reading once and link another source where applicable. Only use `save_anyway` after a warning for a distinct reading or approved correction back to a prior value.
