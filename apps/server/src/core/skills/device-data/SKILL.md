---
name: device-data
description: Read synced device data, including sleep, workouts, heart readings and alerts.
---

# Device data

Synced data stays separate from saved records unless the user asks and confirms a save. Use analysis for comparisons or calculations.

- `get_device_trends` without arguments shows coverage. Request daily summaries, sleep, workouts or sparse trends as needed. Use week or month for long spans. When incomplete, continue with `next` as `after` and the same filters.
- `get_device_window` covers up to 72 hours around a symptom or night, including 15-minute buckets, sleep stages, workouts and alerts. Align `reporting_zone` and UTC offsets with the Mac's local dose times.
- `get_device_readings` gives individual workouts, nights, blood pressure pairs, weight, glucose, rhythm alerts and ECGs.
- Check coverage and last sync. Explain missing, stale or limited history. `empty_guarded` means Rufi kept previous history after an empty response. Missing data never means zero. The source already combines devices for daily summaries and 15-minute buckets.
- Sleep groups by local wake day. The longest episode is main, others are naps. Include both for totals and split shifts. Sleeping wrist temperature is skin temperature. Compare it with the person's own recent nights. Never use it as a fever reading.
- Report events that coincide without inferring cause.
