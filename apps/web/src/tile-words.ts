import type { Tile } from "@rufi/contracts/record";
import { printedDate } from "./dates.ts";
import { plural } from "./signals/format.ts";

/**
 * What a tile says under its title: nothing until the record is read, and
 * `fallbackEmpty` when it holds none, which never says there are none.
 */
export function contextForTile(
  tile: Tile | undefined,
  fallbackEmpty: string,
): string {
  if (!tile) return "";
  if (tile.noneKnown !== undefined) {
    return tile.noneKnown === ""
      ? "None known"
      : `None known · ${printedDate(tile.noneKnown)}`;
  }
  if (tile.count === 0) return fallbackEmpty;
  const latest = tile.latest;
  switch (tile.kind) {
    case "lab_result":
      return [
        plural(tile.count, "test", "tests"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
    case "medicine_use": {
      const active = tile.now ?? 0;
      return active > 0
        ? `${String(active)} active`
        : `${String(tile.count)} in history`;
    }
    case "condition":
      return tile.now
        ? `${String(tile.now)} ongoing`
        : `${String(tile.count)} recorded`;
    case "allergy":
      return tile.now
        ? `${String(tile.now)} active`
        : `${String(tile.count)} recorded`;
    case "visit":
      return [
        plural(tile.count, "visit", "visits"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
    case "measurement":
      return latest
        ? [latest.label, latest.date && printedDate(latest.date)]
            .filter(Boolean)
            .join(" · ")
        : plural(tile.count, "reading", "readings");
    case "symptom":
    case "care_event":
      return [
        plural(tile.count, "entry", "entries"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
  }
}
