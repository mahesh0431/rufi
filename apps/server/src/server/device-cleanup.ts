// Daily device retention clean-up (docs/adr/0039): deletes summaries,
// readings, and workouts older than `device.keep_values` once at start, once
// a day while Rufi runs, and right away when the person shortens Keep values.
import type { Devices } from "../core/devices/devices.ts";
import { errorCode, type Log } from "../platform/logs.ts";

const CLEAN_MS = 24 * 60 * 60 * 1000;

export function deviceCleanup(deps: {
  devices: Pick<Devices, "cleanUp">;
  log: Log;
}) {
  const stop = new AbortController();
  const stopped = () => stop.signal.aborted;
  let wakeUp: (() => void) | undefined;
  let loop: Promise<void> | undefined;
  const state = { asked: false, running: false };
  const isAsked = () => state.asked;

  const rest = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, Math.max(0, ms));
      timer.unref();
      function done() {
        clearTimeout(timer);
        wakeUp = undefined;
        resolve();
      }
      wakeUp = done;
      if (stopped() || isAsked()) done();
    });

  const forever = async () => {
    while (!stopped()) {
      state.asked = false;
      state.running = true;
      try {
        const gone = await deps.devices.cleanUp();
        if (gone.values > 0) {
          deps.log("devices.cleaned", { count: gone.values });
        }
      } catch (error) {
        deps.log("devices.failed", { error: errorCode(error) });
      } finally {
        state.running = false;
      }
      if (!stopped() && !isAsked()) await rest(CLEAN_MS);
    }
  };

  return {
    start: () => {
      loop ??= forever();
    },
    cleanSoon: () => {
      state.asked = true;
      wakeUp?.();
    },
    cleaning: () => state.asked || state.running,
    close: async () => {
      stop.abort();
      wakeUp?.();
      await loop;
    },
  };
}
