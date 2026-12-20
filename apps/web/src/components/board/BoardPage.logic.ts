// The harness server owns stages, readiness and claims; this only arranges its board for display.
// The tone rule and the off-grid rule mirror the harness's own client (src/web/gridTone.ts and
// src/web/offGridTickets.ts in guti-io/workflow-harness), so a card reads the same in both places.

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import {
  IssueTrackerKind,
  threadIssueKeyOf,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const HARNESS_STAGES = [
  "triage",
  "implement",
  "decompose",
  "implement-spec",
  "wayfinder-map",
  "wayfinder-ticket",
  "human-held",
  "unclassified",
] as const;

export type HarnessStage = (typeof HARNESS_STAGES)[number];

const HarnessBlockerSchema = Schema.Struct({
  repo: Schema.String,
  issueId: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

const HarnessBoardCardSchema = Schema.Struct({
  repo: Schema.String,
  issueId: Schema.String,
  title: Schema.String,
  url: Schema.String,
  labels: Schema.Array(Schema.String),
  assignees: Schema.Array(Schema.String),
  stage: Schema.Literals(HARNESS_STAGES),
  ready: Schema.Boolean,
  paired: Schema.Boolean,
  conflict: Schema.NullOr(Schema.String),
  blockedBy: Schema.Array(HarnessBlockerSchema),
  session: Schema.NullOr(
    Schema.Struct({ state: Schema.Literals(["running", "idle", "finished", "resumable"]) }),
  ),
  claimedWithoutSession: Schema.Boolean,
  subIssues: Schema.NullOr(Schema.Struct({ total: Schema.Number, completed: Schema.Number })),
});

/** The fields of the harness's `GET /api/board` this page uses. */
export const HarnessBoardSchema = Schema.Struct({
  cards: Schema.Array(HarnessBoardCardSchema),
  issueReferencePrefixes: Schema.Record(Schema.String, Schema.String),
});

export type HarnessBoardCard = typeof HarnessBoardCardSchema.Type;
export type HarnessBoard = typeof HarnessBoardSchema.Type;

export type CardTone = "ready" | "ready-paired" | "in-flight" | "claimed" | "blocked" | "held";

export type CardGroup = "in-progress" | "ready" | "blocked" | "held";

export type CardStatus =
  | NonNullable<HarnessBoardCard["session"]>["state"]
  | Extract<CardTone, "claimed" | "ready" | "ready-paired">;

export interface BoardCardView {
  readonly key: string;
  readonly repo: string;
  readonly issueId: string;
  readonly reference: string;
  readonly title: string;
  readonly url: string;
  /** A decomposed spec has no stage of its own and reads as "spec". */
  readonly stage: HarnessStage | "spec";
  readonly labels: ReadonlyArray<string>;
  readonly tone: CardTone;
  readonly status: CardStatus | null;
  readonly blockers: ReadonlyArray<{
    readonly reference: string;
    readonly title: string;
    readonly url: string;
  }>;
  readonly tickets: { readonly closed: number; readonly total: number } | null;
  readonly launchable: boolean;
  /** The newest T3 Code thread linked to this issue. */
  readonly thread: CardThread | null;
}

export type ThreadActivity = "working" | "waiting" | "finished";

/** The fields of a T3 Code thread shell the Board reads. */
export type BoardThreadShell = ThreadListStatusInput &
  Pick<EnvironmentThreadShell, "environmentId" | "id" | "updatedAt" | "pullRequests" | "issues">;

export interface LinkedThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Null while the thread's server is unreachable: the card shows no state rather than a stale one. */
  readonly activity: ThreadActivity | null;
  readonly updatedAt: string;
  /** The pull request this thread's session opened or linked, if any. */
  readonly reviewUrl: string | null;
}

export type CardThread = Omit<LinkedThread, "updatedAt">;

/** Linked threads by `issueKeyOf`. A plain record, so an unchanged index compares equal. */
export type LinkedThreadsByIssue = Readonly<Record<string, ReadonlyArray<LinkedThread>>>;

// A failed run waits on the operator as much as a question does; an idle runtime has finished its turn.
const ACTIVITY_OF_STATUS: Record<ThreadListStatus, ThreadActivity | null> = {
  preparing: "working",
  working: "working",
  approval: "waiting",
  input: "waiting",
  action: "waiting",
  request: "waiting",
  failed: "waiting",
  limited: "waiting",
  waiting: "finished",
  ready: "finished",
  connecting: null,
  reconnecting: null,
  offline: null,
};

const REVIEWED_SOURCES: ReadonlySet<string> = new Set(["created", "agent"]);

function activityOf(shell: BoardThreadShell): ThreadActivity | null {
  const status = resolveThreadListStatus(shell);
  // T3 Code reads a thread blocked on its own subagent as waiting; on the board it is still at work.
  if (status === "waiting" && shell.runtime?.status === "running") return "working";
  return ACTIVITY_OF_STATUS[status];
}

const GITHUB_TRACKER = IssueTrackerKind.make("github");

/** The key a card's issue and a thread's issue link share. */
function issueKeyOf(issue: {
  readonly host: string;
  readonly repo: string;
  readonly issueId: string;
}): string {
  return threadIssueKeyOf({
    tracker: GITHUB_TRACKER,
    host: issue.host,
    scope: issue.repo,
    key: issue.issueId,
  });
}

/** Indexes loaded threads by the GitHub issues they are linked to. */
export function linkedThreadsByIssue(
  shells: ReadonlyArray<BoardThreadShell>,
): LinkedThreadsByIssue {
  const byIssue: Record<string, LinkedThread[]> = {};
  for (const shell of shells) {
    const issues = (shell.issues ?? []).filter((issue) => issue.tracker === GITHUB_TRACKER);
    if (issues.length === 0) continue;
    const thread: LinkedThread = {
      environmentId: shell.environmentId,
      threadId: shell.id,
      activity: activityOf(shell),
      updatedAt: shell.updatedAt,
      reviewUrl:
        shell.pullRequests.find((pullRequest) => REVIEWED_SOURCES.has(pullRequest.source))?.url ??
        null,
    };
    for (const issue of issues) {
      const key = issueKeyOf({ host: issue.host, repo: issue.scope, issueId: issue.key });
      (byIssue[key] ??= []).push(thread);
    }
  }
  return byIssue;
}

function cardThread(threads: ReadonlyArray<LinkedThread> | undefined): CardThread | null {
  const newest = threads?.toSorted((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  )[0];
  if (newest === undefined) return null;
  const { updatedAt: _updatedAt, ...thread } = newest;
  return thread;
}

export interface BoardFilter {
  readonly stage: HarnessStage | null;
  readonly query: string;
}

export interface BoardView {
  /** Every stage, in workflow order, with the cards the board shows for it. */
  readonly grid: Readonly<Record<HarnessStage, ReadonlyArray<BoardCardView>>>;
  readonly sections: Readonly<Record<CardGroup, ReadonlyArray<BoardCardView>>>;
}

const GROUP_OF_TONE: Record<CardTone, CardGroup> = {
  "in-flight": "in-progress",
  claimed: "in-progress",
  ready: "ready",
  "ready-paired": "ready",
  blocked: "blocked",
  held: "held",
};

function tone(card: HarnessBoardCard): CardTone {
  if (card.session) return "in-flight";
  if (card.ready) return card.paired ? "ready-paired" : "ready";
  if (card.blockedBy.length > 0) return "blocked";
  if (card.assignees.length > 0 || card.claimedWithoutSession) return "claimed";
  return "held";
}

// The harness prepares launches for these two stages only; every other stage launches from its own page.
const LAUNCHABLE_STAGES: ReadonlyArray<HarnessStage> = ["implement", "triage"];

function status(card: HarnessBoardCard, cardTone: CardTone): CardStatus | null {
  if (card.session) return card.session.state;
  if (cardTone === "ready" || cardTone === "ready-paired" || cardTone === "claimed")
    return cardTone;
  return null;
}

// A ready wayfinder ticket in a repo with an open map is already offered by that map.
function isOffGrid(card: HarnessBoardCard, reposWithMap: ReadonlySet<string>): boolean {
  return (
    card.stage === "wayfinder-ticket" &&
    card.session === null &&
    card.assignees.length === 0 &&
    card.conflict === null &&
    reposWithMap.has(card.repo)
  );
}

function reference(
  board: HarnessBoard,
  fromRepo: string,
  issue: { readonly repo: string; readonly issueId: string },
): string {
  const prefix = board.issueReferencePrefixes[issue.repo] ?? "#";
  const local = `${prefix}${issue.issueId}`;
  return issue.repo === fromRepo ? local : `${issue.repo}${local}`;
}

function urlHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function toView(
  board: HarnessBoard,
  card: HarnessBoardCard,
  threads: LinkedThreadsByIssue,
): BoardCardView {
  const cardTone = tone(card);
  const thread = cardThread(
    threads[issueKeyOf({ host: urlHost(card.url), repo: card.repo, issueId: card.issueId })],
  );
  return {
    key: `${card.repo}#${card.issueId}`,
    repo: card.repo,
    issueId: card.issueId,
    reference: reference(board, card.repo, card),
    title: card.title,
    url: card.url,
    stage: card.stage === "unclassified" && card.labels.includes("spec") ? "spec" : card.stage,
    labels: card.labels,
    tone: cardTone,
    status: status(card, cardTone),
    blockers: card.blockedBy.map((blocker) => ({
      reference: reference(board, card.repo, blocker),
      title: blocker.title,
      url: blocker.url,
    })),
    tickets:
      card.labels.includes("spec") && card.subIssues && card.subIssues.total > 0
        ? { closed: card.subIssues.completed, total: card.subIssues.total }
        : null,
    // No linked-thread check: the harness's claim on launch is what stops a second one, and a
    // linked thread may only have filed or discussed the issue.
    launchable:
      LAUNCHABLE_STAGES.includes(card.stage) &&
      (cardTone === "ready" || cardTone === "ready-paired"),
    thread,
  };
}

function matches(card: HarnessBoardCard, view: BoardCardView, needle: string): boolean {
  if (needle === "") return true;
  return `${view.title} ${view.reference} ${card.issueId}`.toLowerCase().includes(needle);
}

export function boardView(
  board: HarnessBoard,
  filter: BoardFilter,
  threads: LinkedThreadsByIssue,
): BoardView {
  const reposWithMap = new Set(
    board.cards.filter((card) => card.stage === "wayfinder-map").map((card) => card.repo),
  );
  const showOffGrid = filter.stage === "wayfinder-ticket";
  const needle = filter.query.trim().toLowerCase();

  const grid = Object.fromEntries(
    HARNESS_STAGES.map((stage) => [stage, [] as BoardCardView[]]),
  ) as Record<HarnessStage, BoardCardView[]>;
  const sections: Record<CardGroup, BoardCardView[]> = {
    "in-progress": [],
    ready: [],
    blocked: [],
    held: [],
  };

  for (const card of board.cards) {
    if (!showOffGrid && isOffGrid(card, reposWithMap)) continue;
    const view = toView(board, card, threads);
    grid[card.stage].push(view);
    if ((filter.stage === null || card.stage === filter.stage) && matches(card, view, needle)) {
      sections[GROUP_OF_TONE[view.tone]].push(view);
    }
  }
  return { grid, sections };
}

/**
 * Whether a T3 Code project's own repository is the card's repo. Issue-link resolution also lends
 * another project on the same host for reading, which must never become where a launch runs.
 */
export function isProjectOfRepo(
  identity: { readonly owner?: string; readonly name?: string } | null | undefined,
  repo: string,
): boolean {
  if (!identity?.owner || !identity.name) return false;
  return `${identity.owner}/${identity.name}`.toLowerCase() === repo.toLowerCase();
}
