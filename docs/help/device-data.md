# Device data

Device data is what your devices measure, such as your heart rate, steps, sleep, workouts, blood pressure, weight, glucose, and heart rhythm alerts from Apple Health. Rufi keeps it apart from your health record: nobody confirms each synced value in the chat, and Rufi AI reads it through dedicated read-only tools whenever you ask about trends, a specific time window, or recent readings. On your Mac, [Settings › Data](rufi:/settings/data) › **Device data** shows your connected sources, **Keep values**, and **Clear**. This page says how your iPhone sends it, what Rufi keeps, how the AI reads it, and how Settings manages it.

Rufi on your iPhone sends it (see [Apple Health from your iPhone](#apple-health-from-your-iphone)). A developer can also put fictional device data in with the terminal (see [For developers](#for-developers)).

## Apple Health from your iPhone

Pair Rufi on your iPhone with your Mac first (see [iPhone](iphone.md)). Then, on the iPhone, open **This iPhone** (your initials at the bottom of the sidebar: tap the sidebar button at the top left) › **Apple Health**.

1. Tap **Connect Apple Health**. Apple's own sheet asks which heart data Rufi may read: heart rate and resting heart rate. Rufi only reads; it never writes to Apple Health. You can change what you allowed later in the Health app: tap your picture, then Apps › Rufi.
2. The page shows your latest resting heart rate and heart rate, from Apple Health, with when each was measured: **today**, a time, or the date when it isn't from today. During a workout Apple Health may keep many readings as one value: the number shown is the last reading, with its own time.
3. Tap **Sync for Asha** (with the name of the person the iPhone was paired for). Rufi sends everything Apple Health lets it read the first time, then only what is new since. The line under it counts while it sends, then says **Last sent 09:14 · 5,752 readings**, or **Last checked 09:14 · nothing new**. Keep Rufi open meanwhile; the first sync of years of heart data can take a while.

**Stop** stops at once. Nothing is lost or sent twice: the next sync starts after the last part your Mac said it has. The same happens if you leave Rufi, lock the iPhone, or the Mac can't be reached part way; when your Mac had a part already, it keeps it once.

What a sync sends goes into this iPhone's own device source on the Mac, made at its first sync and named as the iPhone, under the person the iPhone was paired for. Rufi on the Mac stores each part as it came and converts it in the background. Values from your Apple Watch that two iPhones both send are kept once.

**Only recent history.** If you allowed Rufi to read only recent history in Apple's sheet, the page says from when, for example **Apple Health lets Rufi read heart rate from 2 Aug 2026.** After you allow more in the Health app (tap your picture, then Apps › Rufi), tap **Read History Again**: Rufi reads everything Apple Health now lets it read and sends it again. What your Mac has stays, and it keeps each value once.

When a sync stops, the page says why in one line:

- **Can't reach Rufi.** Check Rufi is open on your Mac and your connection is up, then tap Sync again.
- **Unlock your iPhone to sync.** iOS doesn't let apps read Apple Health while the iPhone is locked.
- **A heart-rate value from 14 Mar 2024 is too large for Rufi on your Mac.** One value, such as a very long workout's readings, is larger than Rufi takes at once (4 MB). Sync stops at it each time; nothing is cut or skipped.
- **Rufi lost its place in Apple Health.** Tap **Read History Again**.
- **Rufi on your Mac couldn't store this.** Look at Settings › Data › Device data on your Mac, for example for a full disk.
- **Rufi on your Mac refused a batch, or Update Rufi on your iPhone (or on your Mac) so they match.** The two were built for different versions: update the older one.

**No heart data from Apple Health** means Rufi found nothing it may read: either there is none, or you didn't allow it. Apple Health doesn't tell apps which.

Unpairing the iPhone, on either side, stops its syncs; what it sent stays on your Mac. After pairing again, the first sync sends everything again, and your Mac keeps each value once. After a restore on your Mac, pair the iPhone again.

## What Rufi keeps

- **Device sources.** A source is one device, such as your iPhone, connected for one person for good. Its data goes only into that person's device data, with its reporting time zone saved on first sync so short trips don't shift daily history.
- **Summaries.** Source-merged daily totals and averages (steps, active energy, heart rate, resting heart rate, HRV, SpO₂, VO₂ max, respiratory rate, sleeping wrist temperature, distance, exercise minutes, flights climbed), plus 15-minute UTC-aligned buckets for heart rate, steps, and active energy.
- **Readings.** Individual events and intervals keyed by the source's own ID: sleep stages, paired blood pressure, weight, body fat, blood glucose (with meal context), AFib burden, high/low heart rate and rhythm/hypertension alerts, and ECG classification.
- **Workouts.** Exercise sessions with activity, duration, distance, active calories, and average/max heart rate.
- **Sync coverage.** When each metric last synced, how far back history reaches, and whether an empty read from Apple Health was guarded so existing history stayed intact.

## How Rufi AI reads device data

In the chat, Rufi AI reads only the active person's device data through three bounded, read-only tools (it never queries the database directly):

- **Trends:** daily, weekly, or monthly summaries, nightly sleep totals (with circular bedtime averages), workouts, and sparse readings, alongside coverage so missing days are never treated as zero.
- **Time window (up to 72 hours):** 15-minute heart rate, steps, and active energy, single-night sleep stage hypnograms, and all clinical readings, alerts, and workouts in local reporting time so they line up with your medicine dose log.
- **Readings list:** bounded, newest-first lists of clinical readings, workouts, or summarized sleep nights.

Sleep nights are worked out on read from stored sleep stage intervals: asleep intervals within 90 minutes cluster into one episode, one source wins each episode so Watch and third-party apps never double-count, and each episode belongs to the day you woke up (the longest is your main sleep; shorter ones are naps).

A day with no value means nothing was measured or sent that day, not zero. If Apple Health returns no data for a summary range where Rufi already has history (for example, if read permission was turned off), Rufi keeps what it has rather than erasing it.

## Settings › Data › Device data

The section shows once a device source exists: an iPhone's first sync makes one. Each source has one line: the system and device, the person, how many items Rufi has from it, and when it last synced. If Apple Health returned no data for some metrics while Rufi already had history, a short note says Rufi kept what it has.

Click **Clear** next to a source to erase all synced device data from that source after confirming. Your iPhone can sync again later.

## Keep values

**Keep values** says how long Rufi keeps device data: **30 days**, **12 months** or **Forever** (the first choice). It is for everyone in this data folder. Values are aged by when they were measured: 30 days is the last 30 × 24 hours, 12 months the last 365 days.

When you choose a shorter time, Rufi says how many values it would delete, measured before which day, and asks. Nothing changes until you click **Delete**; then Rufi deletes them in the background, and from then on doesn't keep values older than that. Settings says **Deleting values older than you keep…** meanwhile, and you can go on using Rufi. **Cancel** keeps everything. A longer time saves at once, but what was deleted doesn't come back.

Older backups still hold what was deleted until Rufi prunes them, and the backup made before an upgrade keeps it until you delete it (see [Backups and export](backups-and-export.md)). Values that came in since the last backup are in none.

## What Rufi can't know

- A value the device deleted before it sent anything never reaches Rufi.
- A value Apple Health no longer has can't be sent again.
- A missing day is unknown, not zero.

## For developers

With Rufi closed, and `RUFI_HOME` set to a fictional data folder:

1. `pnpm rufi device-source add "Asha's iPhone" --system apple_health --person asha` makes a source and prints its ID. Leave out `--person` only when the folder has one person; otherwise nothing is made, and the command lists who is there.
2. `pnpm rufi device-import <file> --source <id>` takes a file with one `DeviceSyncRequest` JSON object per line and applies each payload synchronously. It stops at the first line it refuses, saying why.
3. `pnpm rufi device-source list` shows each source with its summaries, readings, and workouts counts.
