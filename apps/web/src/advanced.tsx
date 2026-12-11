// System prompt overrides in Settings › Data & Advanced: editable instruction
// parts excluding the duplicate `words` box (lives in AI & Chat) and internal
// `wordsIntro` wrapper. Each part keeps a Reset to default action.
import type {
  InstructionPart,
  InstructionPartId,
} from "@rufi/contracts/instructions";
import { useMutation } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { editInstruction, useInstructions } from "./reads.ts";
import { useSavedText } from "./settings-link.tsx";
import { Button, Problem, Section } from "./ui.tsx";

/** Each shown part's title and concise 1-line hint. */
const PARTS: Record<
  Exclude<InstructionPartId, "words">,
  { title: string; about: string }
> = {
  safety: {
    title: "Safety & emergencies",
    about: "How Rufi responds to urgent messages using your emergency region.",
  },
  core: {
    title: "Core health instructions",
    about:
      "How Rufi reads and updates your record, asks before saving, and uses tools.",
  },
  visual: {
    title: "Visual & chart instructions",
    about: "When and how Rufi draws charts, comparisons, or cards in a reply.",
  },
  style: {
    title: "Reply style prompt",
    about:
      "The prompt line for the active reply style; each style keeps its own edit.",
  },
  wordsIntro: {
    title: "Before your own words",
    about:
      "Legacy lead-in before your personal instructions; reset to restore Rufi's default.",
  },
};

export function isShownInstructionPart(
  part: InstructionPart,
): part is InstructionPart & {
  id: Exclude<InstructionPartId, "words">;
} {
  if (part.id === "words") return false;
  if (part.id === "wordsIntro") return part.edited;
  return true;
}

export function AdvancedOptions() {
  const instructions = useInstructions();
  const visible = instructions.data?.filter(isShownInstructionPart);
  return (
    <div className="flex flex-col gap-5">
      <p className="text-xs text-muted">
        Edits apply from your next reply; Reset to default restores Rufi's
        built-in prompt.
      </p>
      {visible === undefined
        ? instructions.error && (
            <Problem
              error={instructions.error}
              retry={() => void instructions.refetch()}
            />
          )
        : visible.map((part) => <PartEditor key={part.id} part={part} />)}
    </div>
  );
}

/** One part: its text to edit, saved when you leave it or close Settings, and Reset. */
function PartEditor({
  part,
}: {
  part: InstructionPart & {
    id: Exclude<InstructionPartId, "words">;
  };
}) {
  const save = useMutation({
    mutationFn: (edit: string | null) => editInstruction(part.id, edit),
  });
  const text = useSavedText(part.text, save.mutateAsync);
  const { title, about } = PARTS[part.id];
  return (
    <Section title={title}>
      <div className="flex items-center gap-2">
        {part.edited && (
          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent-ink">
            Edited
          </span>
        )}
        <p className="flex-1 text-xs text-muted">{about}</p>
        {part.edited && (
          <Button
            icon={RotateCcw}
            busy={save.isPending && save.variables === null && "Resetting…"}
            onClick={() => {
              save.mutateAsync(null).then(text.drop, () => undefined);
            }}
          >
            Reset to default
          </Button>
        )}
      </div>
      <textarea
        aria-label={title}
        value={text.text}
        spellCheck={false}
        rows={part.id === "core" ? 12 : 5}
        onChange={(event) => {
          text.type(event.target.value);
        }}
        onBlur={text.leave}
        className="w-full resize-y rounded-lg border border-line bg-surface px-2.5 py-2 font-mono text-xs"
      />
      {save.error && (
        <p role="alert" className="text-xs text-muted">
          {save.error.message}
        </p>
      )}
    </Section>
  );
}
