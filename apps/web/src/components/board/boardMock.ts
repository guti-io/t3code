// oxlint-disable t3code/no-untranslated-copy -- sample issue titles are data; the real page reads the harness board
export type BoardStage =
  | "triage"
  | "decompose"
  | "implement"
  | "implement-spec"
  | "wayfinder-map"
  | "wayfinder-ticket"
  | "human-held";

export type BoardCardState = "running" | "review" | "ready" | "blocked" | "held";

export interface BoardCard {
  readonly repo: string;
  readonly id: number;
  readonly title: string;
  readonly stage: BoardStage;
  readonly state: BoardCardState;
  readonly labels: ReadonlyArray<string>;
  readonly blockedBy?: ReadonlyArray<number>;
  readonly tickets?: { readonly closed: number; readonly total: number };
  readonly session?: { readonly model: string; readonly elapsed: string; readonly context: string };
  readonly pullRequest?: number;
}

export const BOARD_STAGES: ReadonlyArray<BoardStage> = [
  "triage",
  "decompose",
  "implement",
  "implement-spec",
  "wayfinder-map",
  "wayfinder-ticket",
  "human-held",
];

// Static sample data: the real page reads the harness server's board.
export const BOARD_CARDS: ReadonlyArray<BoardCard> = [
  {
    repo: "guti-io/workflow-harness",
    id: 714,
    title: "The composer gives way to an open grilling round",
    stage: "implement",
    state: "running",
    labels: ["ready-for-agent"],
    session: { model: "Opus", elapsed: "12m", context: "84k" },
  },
  {
    repo: "guti-io/workflow-harness",
    id: 709,
    title: "Grilling rounds claim a fixed share of the session pane",
    stage: "implement-spec",
    state: "running",
    labels: ["spec"],
    tickets: { closed: 3, total: 5 },
    session: { model: "Opus", elapsed: "41m", context: "131k" },
  },
  {
    repo: "guti-io/storybook-builder",
    id: 88,
    title: "Chapter summaries lose their bullet nesting on export",
    stage: "implement",
    state: "review",
    labels: ["bug", "ready-for-agent"],
    pullRequest: 91,
  },
  {
    repo: "guti-io/workflow-harness",
    id: 721,
    title: "Stage grid squares should say why a card cannot start",
    stage: "triage",
    state: "ready",
    labels: ["needs-triage"],
  },
  {
    repo: "guti-io/workflow-harness",
    id: 718,
    title: "Pull request filter forgets its state axis on reload",
    stage: "implement",
    state: "ready",
    labels: ["bug", "ready-for-agent"],
  },
  {
    repo: "guti-io/workflow-harness",
    id: 702,
    title: "Board launches hand their session to T3 Code",
    stage: "decompose",
    state: "ready",
    labels: ["spec", "ready-for-agent"],
  },
  {
    repo: "guti-io/storybook-builder",
    id: 93,
    title: "Chart the route to a printable family book",
    stage: "wayfinder-map",
    state: "ready",
    labels: ["wayfinder"],
    tickets: { closed: 2, total: 9 },
  },
  {
    repo: "guti-io/storybook-builder",
    id: 97,
    title: "Decide where recorded sessions are transcribed",
    stage: "wayfinder-ticket",
    state: "ready",
    labels: ["wayfinder"],
  },
  {
    repo: "guti-io/workflow-harness",
    id: 719,
    title: "Session rows group by stage in the T3 Code sidebar",
    stage: "implement",
    state: "blocked",
    labels: ["ready-for-agent"],
    blockedBy: [702],
  },
  {
    repo: "guti-io/storybook-builder",
    id: 98,
    title: "Pick the page size once transcription is settled",
    stage: "wayfinder-ticket",
    state: "blocked",
    labels: ["wayfinder"],
    blockedBy: [97],
  },
  {
    repo: "guti-io/workflow-harness",
    id: 690,
    title: "Choose the plan usage meter's reset wording",
    stage: "human-held",
    state: "held",
    labels: ["ready-for-human"],
  },
];
