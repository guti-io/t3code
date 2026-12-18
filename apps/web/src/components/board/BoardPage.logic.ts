// The harness server owns stages, readiness and claims; this only arranges its board for display.
// The tone rule and the off-grid rule mirror the harness's own client (src/web/gridTone.ts and
// src/web/offGridTickets.ts in guti-io/workflow-harness), so a card reads the same in both places.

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

export interface HarnessBlocker {
  readonly repo: string;
  readonly issueId: string;
  readonly title: string;
  readonly url: string;
}

export interface HarnessBoardCard {
  readonly repo: string;
  readonly issueId: string;
  readonly title: string;
  readonly url: string;
  readonly labels: ReadonlyArray<string>;
  readonly assignees: ReadonlyArray<string>;
  readonly stage: HarnessStage;
  readonly ready: boolean;
  readonly paired: boolean;
  readonly conflict: string | null;
  readonly blockedBy: ReadonlyArray<HarnessBlocker>;
  readonly session: { readonly state: "running" | "idle" | "finished" | "resumable" } | null;
  readonly claimedWithoutSession: boolean;
  readonly subIssues: { readonly total: number; readonly completed: number } | null;
}

export interface HarnessBoard {
  readonly cards: ReadonlyArray<HarnessBoardCard>;
  readonly issueReferencePrefixes: Readonly<Record<string, string>>;
}

export type CardTone = "ready" | "ready-paired" | "in-flight" | "claimed" | "blocked" | "held";

export type CardGroup = "in-progress" | "ready" | "blocked" | "held";

export type CardStatus =
  | "running"
  | "idle"
  | "finished"
  | "resumable"
  | "claimed"
  | "ready"
  | "ready-paired";

export interface BoardCardView {
  readonly key: string;
  readonly repo: string;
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

function reference(board: HarnessBoard, from: string, repo: string, issueId: string): string {
  const prefix = board.issueReferencePrefixes[repo] ?? "#";
  return repo === from ? `${prefix}${issueId}` : `${repo}${prefix}${issueId}`;
}

function toView(board: HarnessBoard, card: HarnessBoardCard): BoardCardView {
  const cardTone = tone(card);
  return {
    key: `${card.repo}#${card.issueId}`,
    repo: card.repo,
    reference: reference(board, card.repo, card.repo, card.issueId),
    title: card.title,
    url: card.url,
    stage: card.stage === "unclassified" && card.labels.includes("spec") ? "spec" : card.stage,
    labels: card.labels,
    tone: cardTone,
    status: status(card, cardTone),
    blockers: card.blockedBy.map((blocker) => ({
      reference: reference(board, card.repo, blocker.repo, blocker.issueId),
      title: blocker.title,
      url: blocker.url,
    })),
    tickets:
      card.subIssues && card.subIssues.total > 0
        ? { closed: card.subIssues.completed, total: card.subIssues.total }
        : null,
  };
}

function matches(card: HarnessBoardCard, view: BoardCardView, needle: string): boolean {
  if (needle === "") return true;
  return `${card.title} ${view.reference} ${card.issueId}`.toLowerCase().includes(needle);
}

export function boardView(board: HarnessBoard, filter: BoardFilter): BoardView {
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
    const view = toView(board, card);
    grid[card.stage].push(view);
    if ((filter.stage === null || card.stage === filter.stage) && matches(card, view, needle)) {
      sections[GROUP_OF_TONE[view.tone]].push(view);
    }
  }
  return { grid, sections };
}
