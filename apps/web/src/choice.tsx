// A setting of a few choices, as one segmented control: saved as it is
// chosen, and shown at once on every open page.
import type { Settings } from "@rufi/contracts";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { queries, saveSettings, useSettings } from "./reads.ts";

type Chosen =
  | "appearance"
  | "replyShape"
  | "textSize"
  | "replyStyle"
  | "activity"
  | "replyFlow"
  | "whileReplying"
  | "agentAccess"
  | "showContext";

/**
 * A setting's chosen value, shown at once when a new one is picked, and the
 * pick, saved one at a time so the last is the one kept.
 */
function useChoice<K extends Chosen>(setting: K) {
  const settings = useSettings();
  // What was just chosen, shown until the core has it.
  const [picked, setPicked] = useState<Settings[K]>();
  const choose = useMutation({
    // One save at a time, so the last choice is the one kept.
    scope: { id: setting },
    mutationFn: (value: Settings[K]) => saveSettings({ [setting]: value }),
    onError: () => void queries.invalidateQueries({ queryKey: ["settings"] }),
    onSettled: () => {
      setPicked(undefined);
    },
  });
  return {
    chosen: picked ?? settings.data?.[setting],
    pick: (value: Settings[K]) => {
      setPicked(value);
      // The page takes it at once; the core's answer follows.
      queries.setQueryData(
        ["settings"],
        (old: Settings | undefined) => old && { ...old, [setting]: value },
      );
      choose.mutate(value);
    },
    error: choose.error,
  };
}

/**
 * A segmented radiogroup control, shared by server and browser-local choices.
 * Named by `labelledBy`, a heading the page already has, or else by `label`.
 */
export function RadioChoice<T extends string | boolean>({
  name,
  choices,
  value,
  onChange,
  label,
  labelledBy,
}: {
  name: string;
  choices: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  labelledBy?: string | undefined;
}) {
  const own = useId();
  return (
    <div className="flex items-center gap-3">
      {labelledBy === undefined && <span id={own}>{label}</span>}
      <div
        role="radiogroup"
        aria-labelledby={labelledBy ?? own}
        className="inline-flex rounded-lg border border-line bg-side p-0.5"
      >
        {choices.map((choice) => (
          <label
            key={String(choice.value)}
            className="relative rounded-md px-3 py-0.5 text-muted has-checked:bg-surface has-checked:text-ink has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-accent"
          >
            <input
              type="radio"
              name={name}
              value={String(choice.value)}
              checked={value === choice.value}
              onChange={() => {
                onChange(choice.value);
              }}
              // Over the whole segment, unseen: the segment is the radio.
              className="absolute inset-0 m-0 cursor-pointer opacity-0"
            />
            {choice.label}
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * The choices of a setting, the chosen one checked. Named by `labelledBy`,
 * a heading the page already has, or else by its own `label`.
 */
export function SettingChoice<K extends Chosen>({
  setting,
  choices,
  label,
  labelledBy,
  normalize,
}: {
  setting: K;
  choices: readonly { value: Settings[K]; label: string }[];
  label: string;
  labelledBy?: string | undefined;
  normalize?: ((value: Settings[K]) => Settings[K]) | undefined;
}) {
  const { chosen, pick, error } = useChoice(setting);
  if (chosen === undefined) return null;
  const current = normalize ? normalize(chosen) : chosen;
  return (
    <div className="flex flex-col gap-1.5">
      <RadioChoice
        name={setting}
        choices={choices}
        value={current}
        onChange={pick}
        label={label}
        labelledBy={labelledBy}
      />
      {error && (
        <p role="alert" className="text-muted">
          {error.message}
        </p>
      )}
    </div>
  );
}
