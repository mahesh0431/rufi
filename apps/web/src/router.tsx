// The pages and their addresses. Every page draws inside the frame, so a page
// that fails leaves the sidebar working.
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Navigate,
  redirect,
  useLocation,
} from "@tanstack/react-router";
import type { PageKind } from "@rufi/contracts/record";
import { House } from "lucide-react";
import { lazy, type ReactNode } from "react";
import { ChatPage } from "./chat.tsx";
import { Frame } from "./frame.tsx";
import { isPageKind, pageOf } from "./record-kinds.ts";
import { usePeople, useRecordDetail } from "./reads.ts";
import { settingsSearch } from "./settings-link.tsx";
import { buttonLook, ICON, Problem } from "./ui.tsx";

const BriefsPage = lazy(() =>
  import("./brief.tsx").then((m) => ({ default: m.BriefsPage })),
);
const MyHealthPage = lazy(() =>
  import("./my-health.tsx").then((m) => ({ default: m.MyHealthPage })),
);
const SignalsPage = lazy(() =>
  import("./signals.tsx").then((m) => ({ default: m.SignalsPage })),
);
const SignalDetailPage = lazy(() =>
  import("./signals.tsx").then((m) => ({ default: m.SignalDetailPage })),
);
const DocumentPage = lazy(() =>
  import("./document-page.tsx").then((m) => ({ default: m.DocumentPage })),
);
const DocumentsPage = lazy(() =>
  import("./documents.tsx").then((m) => ({ default: m.DocumentsPage })),
);
const FollowUpsPage = lazy(() =>
  import("./follow-ups.tsx").then((m) => ({ default: m.FollowUpsPage })),
);
const HelpPage = lazy(() =>
  import("./help-page.tsx").then((m) => ({ default: m.HelpPage })),
);
const OverviewPage = lazy(() =>
  import("./overview.tsx").then((m) => ({ default: m.OverviewPage })),
);
const RecordPage = lazy(() =>
  import("./record.tsx").then((m) => ({ default: m.RecordPage })),
);
const SignIn = lazy(() =>
  import("./signin.tsx").then((m) => ({ default: m.SignIn })),
);
const LabsPage = lazy(() =>
  import("./labs.tsx").then((m) => ({ default: m.LabsPage })),
);
const VitalsPage = lazy(() =>
  import("./vitals.tsx").then((m) => ({ default: m.VitalsPage })),
);
const MedicinesPage = lazy(() =>
  import("./medicines.tsx").then((m) => ({ default: m.MedicinesPage })),
);
const ThreadPage = lazy(() =>
  import("./threads.tsx").then((m) => ({ default: m.ThreadPage })),
);

// `?settings=<group>`, on any page: Settings open over it (settings-link.tsx).
const root = createRootRoute({
  component: Frame,
  validateSearch: settingsSearch,
});

const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  // First run, until it is done, is the frame's.
  component: function Home() {
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data[0];
    return person ? <OverviewPage key={person.id} person={person} /> : null;
  },
});

const chat = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/chat",
  // The message a record's source opens the chat at.
  validateSearch: (search): { entry?: string } =>
    typeof search["entry"] === "string" ? { entry: search["entry"] } : {},
  component: function Chat() {
    const { personId } = chat.useParams();
    const { entry } = chat.useSearch();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <ChatPage key={personId} person={person} at={entry} />;
  },
});

const myHealth = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/health",
  component: function MyHealth() {
    const { personId } = myHealth.useParams();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <MyHealthPage key={personId} person={person} />;
  },
});

// Legacy Browse path redirects cleanly to My Health.
const browse = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/browse",
  beforeLoad: ({ params }) => {
    redirect({
      to: "/people/$personId/health",
      params: { personId: params.personId },
      replace: true,
      throw: true,
    });
  },
});

const signals = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/signals",
  component: function Signals() {
    const { personId } = signals.useParams();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <SignalsPage key={personId} person={person} />;
  },
});

const signalDetailSearch = (
  search: Record<string, unknown>,
): { source?: string; producer?: string; date?: string } => ({
  ...(typeof search["source"] === "string" && search["source"] !== ""
    ? { source: search["source"] }
    : {}),
  ...(typeof search["producer"] === "string" && search["producer"] !== ""
    ? { producer: search["producer"] }
    : {}),
  ...(typeof search["date"] === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(search["date"])
    ? { date: search["date"] }
    : {}),
});

const signalDetail = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/signals/$metric",
  validateSearch: signalDetailSearch,
  component: function SignalDetail() {
    const { personId, metric } = signalDetail.useParams();
    const { source, producer, date } = signalDetail.useSearch();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return (
      <SignalDetailPage
        key={`${personId}/${metric}`}
        person={person}
        metric={metric}
        {...(source !== undefined && { source })}
        {...(producer !== undefined && { producer })}
        {...(date !== undefined && { initialDate: date })}
      />
    );
  },
});

const documents = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/documents",
  component: function Documents() {
    const { personId } = documents.useParams();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <DocumentsPage key={personId} person={person} />;
  },
});

const document = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/documents/$documentId",
  // The page a record cites, by its position.
  validateSearch: (search): { page?: number } =>
    typeof search["page"] === "number" ? { page: search["page"] } : {},
  component: function Document() {
    const { personId, documentId } = document.useParams();
    const { page } = document.useSearch();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return (
      <DocumentPage
        key={`${documentId} ${String(page)}`}
        person={person}
        documentId={documentId}
        cited={page}
      />
    );
  },
});

/**
 * The address of results before they had two pages, `record/result`: it
 * opens the page of the row's category, or Lab results when no row is
 * asked for (or it can't be read).
 */
function ResultsBefore({
  personId,
  open,
}: {
  personId: string;
  open?: string;
}) {
  const to = (kind: PageKind) => (
    <Navigate
      to="/people/$personId/record/$kind"
      params={{ personId, kind }}
      search={open === undefined ? {} : { open }}
      replace
    />
  );
  if (open === undefined) return to("lab_result");
  return <ResultBefore personId={personId} open={open} to={to} />;
}

function ResultBefore({
  personId,
  open,
  to,
}: {
  personId: string;
  open: string;
  to: (kind: PageKind) => ReactNode;
}) {
  const detail = useRecordDetail(personId, "result", open);
  if (detail.isPending) return null;
  const row = detail.data?.row;
  return to(
    (row !== undefined && !("problem" in row) && pageOf(row)) || "lab_result",
  );
}

/**
 * A lab result's address, `record/lab_result?open=<id>`: it opens on its
 * test's page, or Lab results when it can't be read.
 */
function LabResultAt({ personId, open }: { personId: string; open: string }) {
  const detail = useRecordDetail(personId, "result", open);
  if (detail.isPending) return null;
  const row = detail.data?.row;
  if (row === undefined || "problem" in row || row.kind !== "result") {
    return (
      <Navigate
        to="/people/$personId/record/$kind"
        params={{ personId, kind: "lab_result" }}
        replace
      />
    );
  }
  return (
    <Navigate
      to="/people/$personId/tests/$testId"
      params={{ personId, testId: row.in_test }}
      search={{ open }}
      replace
    />
  );
}

/** `?open=<id>`: the row to open and bring into view. */
const openSearch = (search: Record<string, unknown>): { open?: string } =>
  typeof search["open"] === "string" ? { open: search["open"] } : {};

const record = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/record/$kind",
  validateSearch: (search) => ({
    ...openSearch(search),
    ...(search["type"] === "procedure" && { type: "procedure" }),
  }),
  component: function Record() {
    const { personId, kind } = record.useParams();
    const { open, type } = record.useSearch();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (person && kind === "result") {
      return (
        <ResultsBefore
          personId={personId}
          {...(open !== undefined && { open })}
        />
      );
    }
    // Lab results lists tests; a lab result opens on its test's page.
    if (person && kind === "lab_result") {
      return open === undefined ? (
        <LabsPage key={personId} person={person} />
      ) : (
        <LabResultAt key={open} personId={personId} open={open} />
      );
    }
    // A visit opens on its own page, whichever link asked for it.
    if (person && kind === "visit" && open !== undefined) {
      return (
        <Navigate
          to="/people/$personId/visits/$visitId"
          params={{ personId, visitId: open }}
          replace
        />
      );
    }
    if (!person || !isPageKind(kind) || kind === "lab_result") {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    if (kind === "measurement") {
      return <VitalsPage key={personId} person={person} opened={open} />;
    }
    if (kind === "medicine_use") {
      return <MedicinesPage key={personId} person={person} opened={open} />;
    }
    return (
      <RecordPage
        key={`${personId}/${kind}`}
        person={person}
        kind={kind}
        proceduresOnly={
          kind === "care_event" && type === "procedure" && open === undefined
        }
        opened={open}
      />
    );
  },
});

const visit = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/visits/$visitId",
  component: function Visit() {
    const { personId, visitId } = visit.useParams();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return (
      <RecordPage
        key={personId}
        person={person}
        kind="visit"
        opened={visitId}
      />
    );
  },
});

const test = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/tests/$testId",
  validateSearch: openSearch,
  component: function Test() {
    const { personId, testId } = test.useParams();
    const { open } = test.useSearch();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return (
      <LabsPage key={personId} person={person} testId={testId} opened={open} />
    );
  },
});

const followUps = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/follow-ups",
  validateSearch: openSearch,
  component: function FollowUps() {
    const { personId } = followUps.useParams();
    const { open } = followUps.useSearch();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <FollowUpsPage key={personId} person={person} opened={open} />;
  },
});

const thread = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/threads/$threadId",
  component: function ThreadAt() {
    const { personId, threadId } = thread.useParams();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <ThreadPage key={threadId} person={person} threadId={threadId} />;
  },
});

const briefsList = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/briefs",
  component: function BriefsList() {
    const { personId } = briefsList.useParams();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <BriefsPage key={personId} person={person} />;
  },
});

const brief = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/briefs/$briefId",
  component: function Brief() {
    const { personId, briefId } = brief.useParams();
    const people = usePeople();
    if (people.data === undefined) {
      return people.error ? (
        <div className="px-6 py-8">
          <Problem error={people.error} retry={() => void people.refetch()} />
        </div>
      ) : null;
    }
    const person = people.data.find((p) => p.id === personId);
    if (!person) {
      return <div className="px-6 py-8 text-muted">There is no page here.</div>;
    }
    return <BriefsPage key={personId} person={person} briefId={briefId} />;
  },
});

// Addresses of the conversations Rufi once had lead to the person's chat.
const conversation = createRoute({
  getParentRoute: () => root,
  path: "/people/$personId/conversations/$conversationId",
  beforeLoad: ({ params }) => {
    redirect({
      to: "/people/$personId/chat",
      params: { personId: params.personId },
      replace: true,
      throw: true,
    });
  },
});

// Settings' address before it was a pop-up: Today, with Settings open.
const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  beforeLoad: () => {
    redirect({
      to: "/",
      search: { settings: "general" },
      replace: true,
      throw: true,
    });
  },
});

const signIn = createRoute({
  getParentRoute: () => root,
  path: "/sign-in",
  component: function SignInPage() {
    return (
      <div className="mx-auto flex max-w-[620px] flex-col gap-8 px-6 py-7">
        <h1 className="text-2xl font-bold tracking-tight">Sign in</h1>
        <section>
          <h2 className="mb-2 font-semibold">Codex</h2>
          <SignIn provider="codex" />
        </section>
        <section>
          <h2 className="mb-2 font-semibold">Claude</h2>
          <SignIn provider="claude" />
        </section>
        <section>
          <h2 className="mb-2 font-semibold">Antigravity</h2>
          <SignIn provider="antigravity" />
        </section>
      </div>
    );
  },
});

function useHash() {
  return useLocation({ select: (location) => location.hash });
}

const helpIndex = createRoute({
  getParentRoute: () => root,
  path: "/help",
  component: function HelpIndex() {
    return <HelpPage page="index" hash={useHash()} />;
  },
});

const helpPage = createRoute({
  getParentRoute: () => root,
  path: "/help/$page",
  component: function Help() {
    const { page } = helpPage.useParams();
    return <HelpPage page={page} hash={useHash()} />;
  },
});

export const router = createRouter({
  routeTree: root.addChildren([
    home,
    chat,
    myHealth,
    thread,
    browse,
    signals,
    signalDetail,
    documents,
    document,
    record,
    visit,
    test,
    followUps,
    briefsList,
    brief,
    conversation,
    settings,
    signIn,
    helpIndex,
    helpPage,
  ]),
  defaultErrorComponent: ({ error, reset }) => (
    <div className="px-6 py-8">
      <Problem
        error={new Error("This page couldn't be shown.", { cause: error })}
        retry={reset}
      />
    </div>
  ),
  defaultNotFoundComponent: () => (
    <div className="px-6 py-8 text-muted">
      There is no page here.{" "}
      <Link to="/" className={buttonLook({ look: "quiet" })}>
        <House size={ICON} aria-hidden />
        Go to Focus
      </Link>
    </div>
  ),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
