// Every stored device row names only its metric key, so a key that has
// shipped must stay in the registry for good (docs/adr/0039).
import { expect, it } from "vitest";
import { DEVICE_TYPES } from "./types.ts";

/** Every metric key that has shipped. This list only grows. */
const SHIPPED = [
  "resting_heart_rate",
  "heart_rate",
  "steps",
  "active_energy",
  "walking_heart_rate_average",
  "hrv_sdnn",
  "spo2",
  "respiratory_rate",
  "vo2_max",
  "wrist_temperature",
  "distance_walking_running",
  "exercise_minutes",
  "flights_climbed",
  "sleep",
  "blood_pressure",
  "weight",
  "body_fat",
  "blood_glucose",
  "afib_burden",
  "high_heart_rate_alert",
  "low_heart_rate_alert",
  "irregular_rhythm_alert",
  "hypertension_alert",
  "ecg",
  "workout",
];

it("still has every key that has shipped, with no duplicates", () => {
  const keys = DEVICE_TYPES.map((type) => type.key);
  expect(keys).toEqual(expect.arrayContaining(SHIPPED));
  expect(new Set(keys).size).toBe(keys.length);
});
