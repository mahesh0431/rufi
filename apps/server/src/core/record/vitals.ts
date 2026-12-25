// Vitals: each of the person's body measurements once, with the readings in
// their record and the ones their devices took at home (blood pressure and
// weight, `unified_measurements`), so one chart can show both.
import type { Vitals, VitalReading } from "@rufi/contracts/record";
import { type Kysely, sql } from "kysely";
import type { Store } from "../store/database.ts";
import type { Tables } from "../store/tables.ts";
import { type Kind, kindNamed, type Row } from "./kinds.ts";
import { shown, testPages } from "./views.ts";

/** What a measurement only devices took is called, and its unit. */
const DEVICE_VITALS = [
  { key: "blood_pressure", name: "Blood pressure", unit: "mmHg" },
  { key: "weight", name: "Weight", unit: "kg" },
] as const;

/** The most home readings an answer has, the newest. */
const HOME_READINGS = 1000;

async function homeReadings(
  db: Kysely<Tables>,
  personId: string,
  metric: string,
): Promise<VitalReading[]> {
  const { rows } = await sql<{
    id: string;
    at: string;
    value: number;
    value2: number | null;
    place: string | null;
  }>`SELECT origin_id AS id, measured_at AS at, value, value2, place
    FROM unified_measurements
    WHERE person_id = ${personId} AND metric = ${metric} AND origin = 'device'
    ORDER BY measured_at DESC LIMIT ${HOME_READINGS}`.execute(db);
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    value: row.value,
    ...(row.value2 !== null && { second: row.value2 }),
    ...(row.place !== null && { device: row.place }),
  }));
}

export function vitalViews(store: Store) {
  return {
    vitals: (personId: string): Promise<Vitals> =>
      store.query.transaction().execute(async (db) => {
        const kind = kindNamed("test") as Kind;
        const { rows } = await sql<Row>`SELECT * FROM tests
          WHERE person_id = ${personId} AND category = 'measurement' AND removed = 0
          ORDER BY name`.execute(db);
        const pages = await testPages(
          db,
          personId,
          rows.map((row) => shown(kind, row)),
        );
        const vitals: Vitals["vitals"][number][] = [];
        for (const { key, name, unit } of DEVICE_VITALS) {
          const page = pages.find(
            ({ test }) => "canonical_key" in test && test.canonical_key === key,
          );
          const home = await homeReadings(db, personId, key);
          if (home.length > 0 || (page?.values.length ?? 0) > 0) {
            vitals.push({ key, name, unit, ...page, home });
          }
        }
        for (const page of pages) {
          const { test, values } = page;
          if (
            "problem" in test ||
            test.kind !== "test" ||
            test.canonical_key !== undefined ||
            values.length === 0
          ) {
            continue;
          }
          vitals.push({
            key: test.id,
            name: test.name,
            ...(test.unit !== undefined && { unit: test.unit }),
            ...page,
            home: [],
          });
        }
        return { vitals };
      }),
  };
}
