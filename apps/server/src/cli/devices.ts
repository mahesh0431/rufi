// `pnpm rufi device-source` and `device-import`: developer tool for putting
// fictional device data in while Rufi is closed (docs/help/device-data.md).
// An import file has one DeviceSyncRequest JSON object per line, applied
// synchronously into the named source.
import { createReadStream } from "node:fs";
import type { DeviceSource } from "@rufi/contracts/devices";
import {
  MAX_SYNC_UNCOMPRESSED_BYTES,
  type Devices,
} from "../core/devices/devices.ts";

const SYSTEM_NAMES = { apple_health: "Apple Health" } as const;

/**
 * The file's lines as bytes, without their line ends; a line over `max`
 * bytes is reported as too big and never held whole.
 */
async function* lines(
  path: string,
  max: number,
): AsyncGenerator<Uint8Array | "too_big"> {
  const line = { parts: [] as Buffer[], size: 0, tooBig: false };
  const take = (part: Buffer) => {
    if (line.tooBig || part.length === 0) return;
    line.size += part.length;
    if (line.size > max) {
      line.tooBig = true;
      line.parts = [];
    } else line.parts.push(part);
  };
  const end = () => {
    const whole = line.tooBig ? "too_big" : Buffer.concat(line.parts);
    Object.assign(line, { parts: [], size: 0, tooBig: false });
    return whole;
  };
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      take(chunk.subarray(from, at));
      yield end();
      from = at + 1;
    }
    take(chunk.subarray(from));
  }
  if (line.size > 0 || line.tooBig) yield end();
}

const blank = (line: Uint8Array) =>
  line.every((byte) => byte === 32 || byte === 9 || byte === 13);

/**
 * Applies each JSON line of `path` as one sync payload for `sourceId`; stops
 * at the first refusal. False when it stopped.
 */
export async function importSyncs(
  devices: Pick<Devices, "syncSource">,
  sourceId: string,
  path: string,
  print: (line: string) => void,
): Promise<boolean> {
  let number = 0;
  let applied = 0;
  for await (const line of lines(path, MAX_SYNC_UNCOMPRESSED_BYTES)) {
    number++;
    if (line !== "too_big" && blank(line)) continue;
    if (line === "too_big") {
      print(
        `Line ${String(number)}: refused (bigger than ${String(MAX_SYNC_UNCOMPRESSED_BYTES / 1024 / 1024)} MB).`,
      );
      return false;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
    } catch {
      print(`Line ${String(number)}: refused (not valid JSON).`);
      return false;
    }
    const outcome = await devices.syncSource(sourceId, raw);
    if (outcome.status === "no_such_source") {
      print(
        "Refused: Rufi has no device source with that ID (pnpm rufi device-source list shows them).",
      );
      return false;
    }
    if (outcome.status !== "ok") {
      print(
        `Line ${String(number)}: refused (${outcome.status === "invalid" ? outcome.reason : outcome.status}).`,
      );
      return false;
    }
    applied++;
    const { summaries, readings, workouts, deleted } = outcome.answer.counts;
    print(
      `Line ${String(number)}: synced (${String(summaries)} summaries, ${String(readings)} readings, ${String(workouts)} workouts, ${String(deleted)} deleted).`,
    );
  }
  print(`Done: ${String(applied)} sync payloads applied.`);
  return true;
}

/** One source as `device-source list` prints it. */
export const sourceLine = (
  source: Pick<
    DeviceSource,
    "id" | "name" | "system" | "person" | "summaries" | "readings" | "workouts"
  >,
) =>
  `${source.id}  ${source.name} (${SYSTEM_NAMES[source.system]}) for ${source.person.name}: ${String(source.summaries)} summaries, ${String(source.readings)} readings, ${String(source.workouts)} workouts`;

export const peopleLines = (people: readonly { id: string; name: string }[]) =>
  people.length === 0
    ? ["No one is in this data folder yet. Start Rufi and add someone first."]
    : [
        "Name the person with --person <id>. In this data folder:",
        ...people.map((person) => `  ${person.id}  ${person.name}`),
      ];
