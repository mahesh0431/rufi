// Mac Settings dialog: 4 crisp left-side vertical tabs (General, AI & Chat,
// iPhone & Health, Data & Advanced) with calm Apple-style grouped rows and
// concise 1-line hints. Changes take effect immediately; unsaved text saves
// when leaving a field or closing Settings.
import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import {
  Backups,
  DataFolder,
  MAX_REPLY_WORDS,
  type ProviderStatus,
} from "@rufi/contracts";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRight,
  ChevronDown,
  Database,
  DatabaseBackup,
  Download,
  FolderOpen,
  MessageCircle,
  SlidersHorizontal,
  Smartphone,
  X,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { AdvancedOptions, isShownInstructionPart } from "./advanced.tsx";
import { download, read } from "./api.ts";
import { AppearanceChoice } from "./appearance.tsx";
import { setChatWidth, useChatWidth } from "./chat-width.ts";
import { RadioChoice, SettingChoice } from "./choice.tsx";
import { printedTime } from "./dates.ts";
import { DeviceDataSection } from "./devices.tsx";
import { IPhoneSection } from "./iphone.tsx";
import { ProfileHistory, ProfileSection } from "./profile.tsx";
import {
  queries,
  saveSettings,
  useBackups,
  useDataFolder,
  useInstructions,
  usePeople,
  useProfile,
  useSettings,
  useStatus,
} from "./reads.ts";
import {
  type Group,
  GROUPS,
  type Save,
  SettingsSaves,
  useSavedText,
  useSettingsGroup,
} from "./settings-link.tsx";
import { Button, buttonLook, type Icon, IconButton, Problem } from "./ui.tsx";

const NAMES: Record<Group, { name: string; icon: Icon }> = {
  general: { name: "General", icon: SlidersHorizontal },
  ai: { name: "AI & Chat", icon: MessageCircle },
  iphone: { name: "iPhone & Health", icon: Smartphone },
  data: { name: "Data & Advanced", icon: Database },
};

/**
 * Settings over the page, at the group the address names. Esc, the close
 * button or a click on the page behind closes it; the page stays as it was.
 */
export function SettingsDialog() {
  const group = useSettingsGroup();
  const navigate = useNavigate();
  const show = (next: Group | undefined) =>
    void navigate({
      to: ".",
      search: (previous) => ({ ...previous, settings: next }),
      replace: true,
    });
  const [saves] = useState(() => new Map<Save, Group>());
  // What you typed is saved first: the field you are in as when you leave
  // it, then each part's own. One that fails keeps Settings open at it.
  const close = async () => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    const failed = await Promise.all(
      [...saves].map(([save, at]) =>
        save().then(
          () => undefined,
          () => at,
        ),
      ),
    );
    show(failed.find((at) => at !== undefined));
  };

  return (
    <Dialog.Root
      open={group !== undefined}
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <Dialog.Portal>
        {/* Over the chat panel too: a click here doesn't fold it. */}
        <Dialog.Backdrop
          data-over-chat
          className="fixed inset-0 z-40 bg-ink/20 backdrop-blur-[5px]"
        />
        <Dialog.Popup
          data-over-chat
          className="fixed top-1/2 left-1/2 z-40 flex h-[min(90vh,52rem)] w-[min(92vw,58rem)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16px] border border-line bg-surface shadow-menu outline-none"
        >
          {group !== undefined && (
            <Tabs.Root
              value={group}
              onValueChange={(next: Group) => {
                show(next);
              }}
              orientation="vertical"
              className="flex min-w-0 flex-1"
            >
              <div className="flex w-48 shrink-0 flex-col border-r border-line bg-side px-2.5 py-3.5">
                <Dialog.Title className="px-2.5 pb-3 text-[0.875rem] font-bold">
                  Settings
                </Dialog.Title>
                <Tabs.List activateOnFocus className="flex flex-col gap-0.5">
                  {GROUPS.map((id) => {
                    const { name, icon: Glyph } = NAMES[id];
                    return (
                      <Tabs.Tab
                        key={id}
                        value={id}
                        className="flex cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-2 text-left text-[0.8125rem] font-medium text-muted hover:bg-surface/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent data-active:bg-accent-soft data-active:font-semibold data-active:text-accent-ink"
                      >
                        <Glyph size={15} aria-hidden />
                        {name}
                      </Tabs.Tab>
                    );
                  })}
                </Tabs.List>
              </div>
              <div className="relative flex min-w-0 flex-1 flex-col">
                <Dialog.Close
                  render={
                    <IconButton
                      label="Close"
                      icon={X}
                      className="absolute top-3 right-3 z-10 bg-surface"
                    />
                  }
                />
                {GROUPS.map((id) => (
                  // Mounted while Settings is open: unsaved edits stay intact
                  // when switching tabs.
                  <Tabs.Panel
                    key={id}
                    value={id}
                    keepMounted
                    className="min-h-0 flex-1 overflow-auto px-6 pt-5 pb-8 outline-none"
                  >
                    <h3 className="mb-4 text-[1rem] font-bold tracking-[-0.01em]">
                      {NAMES[id].name}
                    </h3>
                    <div className="flex flex-col gap-4">
                      <SettingsSaves value={{ saves, group: id }}>
                        <GroupOptions group={id} />
                      </SettingsSaves>
                    </div>
                  </Tabs.Panel>
                ))}
              </div>
            </Tabs.Root>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Calm Apple-style grouped card container. */
function GroupCard({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-line overflow-hidden rounded-[13px] border border-line bg-page">
      {children}
    </div>
  );
}

/** Calm grouped row with title + optional 1-line hint on the left and control on the right. */
function GroupRow({
  label,
  hint,
  id,
  children,
}: {
  label: string;
  hint?: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
      <div className="min-w-0 flex-1">
        <div id={id} className="text-[0.8125rem] font-semibold text-ink">
          {label}
        </div>
        {hint !== undefined && (
          <p className="mt-0.5 text-xs text-muted">{hint}</p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** Clean collapsed disclosure section matching Apple Settings style. */
function Disclosure({
  title,
  summary,
  children,
}: {
  title: string;
  summary?: string;
  children: ReactNode;
}) {
  return (
    <details className="group overflow-hidden rounded-[13px] border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-[0.8125rem] hover:bg-page">
        <span className="min-w-0">
          <strong className="font-semibold text-ink">{title}</strong>
          {summary !== undefined && (
            <span className="ml-1.5 text-xs text-muted">{summary}</span>
          )}
        </span>
        <ChevronDown
          size={15}
          aria-hidden
          className="shrink-0 text-muted transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-line bg-page px-3.5 py-3">{children}</div>
    </details>
  );
}

/** The options of one of the 4 Settings tabs. */
function GroupOptions({ group }: { group: Group }) {
  const person = usePeople().data?.[0];
  switch (group) {
    case "general":
      return (
        <>
          <GroupCard>
            <GroupRow
              label="Appearance"
              hint="Follows your Mac or stays light or dark."
              id="appearance-mode"
            >
              <AppearanceChoice labelledBy="appearance-mode" />
            </GroupRow>
            <GroupRow label="Chat width" id="chat-width">
              <ChatWidthChoice labelledBy="chat-width" />
            </GroupRow>
          </GroupCard>

          <div className="rounded-[13px] border border-line bg-page px-3.5 py-3">
            {person && <ProfileSection person={person} />}
          </div>

          <GroupCard>
            <EmergencyRow />
          </GroupCard>

          {person && <ProfileHistoryDisclosure person={person} />}
        </>
      );

    case "ai":
      return (
        <>
          <ProviderCards />

          <GroupCard>
            <GroupRow
              label="Reply style"
              hint="Default look for replies; you can still ask for another style in chat."
              id="reply-style"
            >
              <SettingChoice
                setting="replyStyle"
                label="Reply style"
                labelledBy="reply-style"
                choices={[
                  { value: "visual", label: "Visual" },
                  { value: "balanced", label: "Balanced" },
                  { value: "simple", label: "Simple" },
                ]}
              />
            </GroupRow>
            <ReplyWordsRow />
            <AgentAccessRow />
          </GroupCard>

          <Disclosure
            title="More chat options"
            summary="Activity visibility, Steer vs Queue, Context used"
          >
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div
                    id="activity"
                    className="text-[0.8125rem] font-semibold text-ink"
                  >
                    Activity
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    Start each reply's steps folded to one line above it, or
                    open.
                  </p>
                </div>
                <SettingChoice
                  setting="activity"
                  label="Activity"
                  labelledBy="activity"
                  normalize={(value) =>
                    value === "hidden" ? "working" : value
                  }
                  choices={[
                    { value: "working", label: "Collapsed" },
                    { value: "shown", label: "Always open" },
                  ]}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                <div className="min-w-0 flex-1">
                  <div
                    id="while-replying"
                    className="text-[0.8125rem] font-semibold text-ink"
                  >
                    Sending while Rufi replies
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    What Enter does mid-reply (⌘Enter does the other).
                  </p>
                </div>
                <SettingChoice
                  setting="whileReplying"
                  label="Sending while Rufi replies"
                  labelledBy="while-replying"
                  choices={[
                    { value: "steer", label: "Steer" },
                    { value: "queue", label: "Queue" },
                  ]}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                <div className="min-w-0 flex-1">
                  <div
                    id="show-context"
                    className="text-[0.8125rem] font-semibold text-ink"
                  >
                    Context used
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    Show how much of the AI's memory this chat uses.
                  </p>
                </div>
                <SettingChoice
                  setting="showContext"
                  label="Context used"
                  labelledBy="show-context"
                  choices={[
                    { value: false, label: "Off" },
                    { value: true, label: "On" },
                  ]}
                />
              </div>
            </div>
          </Disclosure>
        </>
      );

    case "iphone":
      return (
        <div className="flex flex-col gap-6">
          <IPhoneSection />
          <DeviceDataSection />
        </div>
      );

    case "data":
      return (
        <>
          <GroupCard>
            <BackupsRow />
            <ExportRow />
            <DataFolderRow />
          </GroupCard>

          <SystemPromptDisclosure />
        </>
      );
  }
}

function ChatWidthChoice({ labelledBy }: { labelledBy: string }) {
  const width = useChatWidth();
  return (
    <RadioChoice
      name="chatWidth"
      label="Chat width"
      labelledBy={labelledBy}
      value={width}
      onChange={(next) => {
        setChatWidth(next);
      }}
      choices={[
        { value: "compact", label: "Compact" },
        { value: "wide", label: "Wide" },
        { value: "full", label: "Full" },
      ]}
    />
  );
}

function ProfileHistoryDisclosure({
  person,
}: {
  person: { id: string; displayName: string };
}) {
  const count = useProfile(person.id).data?.history.length;
  const summary =
    count === undefined
      ? undefined
      : count === 0
        ? "No changes yet"
        : `${String(count)} ${count === 1 ? "change" : "changes"}`;
  return (
    <Disclosure title="Profile history" summary={summary}>
      <ProfileHistory person={person} />
    </Disclosure>
  );
}

function SystemPromptDisclosure() {
  const parts = useInstructions().data?.filter(isShownInstructionPart);
  const editedCount = parts?.filter((p) => p.edited).length ?? 0;
  const summary =
    parts === undefined
      ? undefined
      : editedCount === 0
        ? "All default"
        : `${String(editedCount)} edited`;
  return (
    <Disclosure title="System prompt overrides" summary={summary}>
      <AdvancedOptions />
    </Disclosure>
  );
}

/** Provider status cards for ChatGPT (Codex), Claude, and Antigravity. */
function ProviderCards() {
  const status = useStatus();
  if (status.data === undefined && status.error) {
    return <Problem error={status.error} retry={() => void status.refetch()} />;
  }
  const providers: readonly {
    key: "codex" | "claude" | "antigravity";
    name: string;
    usageUrl?: string;
    state: ProviderStatus | undefined;
  }[] = [
    {
      key: "codex",
      name: "ChatGPT (Codex)",
      usageUrl: "https://chatgpt.com/codex/settings/usage",
      state: status.data?.codex,
    },
    {
      key: "claude",
      name: "Claude",
      state: status.data?.claude,
    },
    {
      key: "antigravity",
      name: "Antigravity",
      state: status.data?.antigravity,
    },
  ];

  return (
    <div className="flex flex-col gap-1.5">
      <GroupCard>
        {providers.map(({ key, name, usageUrl, state }) => {
          const signedIn = state?.state === "signed_in";
          const subtitle =
            signedIn && state.account !== null
              ? state.account
              : !signedIn && state && state.state !== "signed_out"
                ? (state.text ?? undefined)
                : undefined;
          return (
            <div
              key={key}
              className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold text-ink">
                  {name}
                </div>
                {subtitle !== undefined && (
                  <p className="mt-0.5 truncate text-xs text-muted">
                    {subtitle}
                  </p>
                )}
              </div>
              {state !== undefined && (
                <div className="flex items-center gap-2">
                  {signedIn ? (
                    <>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-semibold text-chart-4">
                        <span
                          aria-hidden
                          className="size-1.5 rounded-full bg-chart-4"
                        />
                        Signed in
                      </span>
                      {usageUrl !== undefined && (
                        <a
                          href={usageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={buttonLook({ look: "plain" })}
                        >
                          Usage
                          <ArrowUpRight size={13} aria-hidden />
                        </a>
                      )}
                    </>
                  ) : (
                    <Link
                      to="/sign-in"
                      className={buttonLook({ look: "plain" })}
                    >
                      Sign in
                    </Link>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </GroupCard>
      <p className="px-1 text-xs text-muted">
        The AI reaches your health record only through Rufi.
      </p>
    </div>
  );
}

function ReplyWordsRow() {
  const kept = useSettings().data?.replyWords;
  return (
    <div className="flex flex-col gap-2 px-3.5 py-3">
      <div>
        <label
          htmlFor="reply-words"
          className="text-[0.8125rem] font-semibold text-ink"
        >
          Your own instructions
        </label>
        <p className="mt-0.5 text-xs text-muted">
          Read with every reply; Rufi's record and safety rules still come
          first.
        </p>
      </div>
      {kept !== undefined && <ReplyWords kept={kept} />}
    </div>
  );
}

function ReplyWords({ kept }: { kept: string }) {
  const save = useMutation({
    mutationFn: (replyWords: string) => saveSettings({ replyWords }),
  });
  const words = useSavedText(kept, save.mutateAsync);
  return (
    <>
      <textarea
        id="reply-words"
        aria-label="Your own instructions"
        value={words.text}
        maxLength={MAX_REPLY_WORDS}
        rows={2}
        placeholder="For example: Explain medical terms simply. Use kg and cm."
        onChange={(event) => {
          words.type(event.target.value);
        }}
        onBlur={words.leave}
        className="w-full resize-y rounded-lg border border-line bg-surface px-2.5 py-2 text-[0.8125rem]"
      />
      {save.error && (
        <p role="alert" className="text-xs text-muted">
          {save.error.message}
        </p>
      )}
    </>
  );
}

function AgentAccessRow() {
  const access = useSettings().data?.agentAccess ?? "sandboxed";
  return (
    <GroupRow
      label="AI access"
      hint={
        access === "full"
          ? "Scripts can read and change files anywhere on this Mac."
          : "Runs scripts inside each provider's sandbox."
      }
      id="agent-access"
    >
      <SettingChoice
        setting="agentAccess"
        label="AI access"
        labelledBy="agent-access"
        choices={[
          { value: "sandboxed", label: "Sandboxed" },
          { value: "full", label: "Full access" },
        ]}
      />
    </GroupRow>
  );
}

/** The region whose emergency number the AI gives. */
function EmergencyRow() {
  const settings = useSettings();
  const save = useMutation({
    mutationFn: (emergencyRegion: string | null) =>
      saveSettings({ emergencyRegion }),
  });
  if (settings.data === undefined && settings.error) {
    return (
      <div className="px-3.5 py-3">
        <Problem error={settings.error} retry={() => void settings.refetch()} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <label
            htmlFor="region"
            className="text-[0.8125rem] font-semibold text-ink"
          >
            Emergency number
          </label>
          <p className="mt-0.5 text-xs text-muted">
            Shown if a message sounds urgent.
          </p>
        </div>
        {settings.data && (
          <select
            id="region"
            aria-label="Emergency number"
            value={settings.data.emergencyRegion ?? ""}
            disabled={save.isPending}
            onChange={(event) => {
              save.mutate(event.target.value || null);
            }}
            className="w-56 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[0.8125rem]"
          >
            <option value="">Not set</option>
            {settings.data.regions.map((region) => (
              <option key={region.region} value={region.region}>
                {region.name} ({region.number})
              </option>
            ))}
          </select>
        )}
      </div>
      {save.error && (
        <p role="alert" className="text-xs text-muted">
          {save.error.message}
        </p>
      )}
    </div>
  );
}

function BackupsRow() {
  const backups = useBackups();
  const backUp = useMutation({
    mutationFn: () => read(Backups, "POST", "/api/backups"),
    onSuccess: (status) => queries.setQueryData(["backups"], status),
  });
  const status = backups.data;
  if (status === undefined && backups.error) {
    return (
      <div className="px-3.5 py-3">
        <Problem error={backups.error} retry={() => void backups.refetch()} />
      </div>
    );
  }
  const summary = status
    ? status.last
      ? `Last backup ${printedTime(status.last.createdAt)} · runs daily`
      : status.running
        ? "Backing up…"
        : "No backup yet · runs daily"
    : "Runs automatically each day";

  return (
    <div className="flex flex-col gap-1.5 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[0.8125rem] font-semibold text-ink">
            Automatic backups
          </div>
          <p className="mt-0.5 text-xs text-muted">{summary}</p>
        </div>
        {status && (
          <Button
            icon={DatabaseBackup}
            busy={(status.running || backUp.isPending) && "Backing up…"}
            onClick={() => {
              backUp.mutate();
            }}
          >
            Back up now
          </Button>
        )}
      </div>
      {status?.failed && (
        <p role="alert" className="text-xs text-accent-ink">
          Last try failed {printedTime(status.failed.at)}:{" "}
          {status.failed.reason}.
        </p>
      )}
      {backUp.data?.failed === null && !backUp.isPending && (
        <p role="status" className="text-xs text-muted">
          Backed up just now.
        </p>
      )}
      {backUp.error && (
        <p role="alert" className="text-xs text-muted">
          {backUp.error.message}
        </p>
      )}
    </div>
  );
}

function ExportRow() {
  const exported = useMutation({ mutationFn: () => download("/api/export") });
  return (
    <div className="flex flex-col gap-1.5 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[0.8125rem] font-semibold text-ink">
            Export everything
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Records, chat, and settings in one ZIP.
          </p>
        </div>
        <Button
          icon={Download}
          busy={exported.isPending && "Exporting…"}
          onClick={() => {
            exported.mutate();
          }}
        >
          Export ZIP
        </Button>
      </div>
      {exported.isSuccess && (
        <p role="status" className="text-xs text-muted">
          Exported your data as a zip.
        </p>
      )}
      {exported.error && (
        <p role="alert" className="text-xs text-muted">
          {exported.error.message}
        </p>
      )}
    </div>
  );
}

/** Where Rufi keeps your data, and Show in Finder. */
function DataFolderRow() {
  const folder = useDataFolder();
  const show = useMutation({
    mutationFn: () => read(DataFolder, "POST", "/api/data-folder/show"),
  });
  if (folder.data === undefined && folder.error) {
    return (
      <div className="px-3.5 py-3">
        <Problem error={folder.error} retry={() => void folder.refetch()} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[0.8125rem] font-semibold text-ink">
            Data folder
          </div>
          {folder.data && (
            <p className="mt-0.5 font-mono text-xs break-all text-muted select-text">
              {folder.data.path}{" "}
              <Link
                to="/help/$page"
                params={{ page: "your-data-and-the-ai" }}
                hash="move-your-data"
                className="font-sans underline"
              >
                Move
              </Link>
            </p>
          )}
        </div>
        {folder.data && (
          <Button
            icon={FolderOpen}
            disabled={show.isPending}
            onClick={() => {
              show.mutate();
            }}
          >
            Show in Finder
          </Button>
        )}
      </div>
      {show.error && (
        <p role="alert" className="text-xs text-muted">
          {show.error.message}
        </p>
      )}
    </div>
  );
}
