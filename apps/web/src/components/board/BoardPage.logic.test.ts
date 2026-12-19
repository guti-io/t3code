import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import {
  boardView,
  isProjectOfRepo,
  issueKeyOf,
  type HarnessBoard,
  type HarnessBoardCard,
  type LinkedThread,
} from "./BoardPage.logic";

const REPO = "guti-io/workflow-harness";

function card(issueId: string, overrides: Partial<HarnessBoardCard> = {}): HarnessBoardCard {
  return {
    repo: REPO,
    issueId,
    title: `Issue ${issueId}`,
    url: `https://github.com/${REPO}/issues/${issueId}`,
    labels: [],
    assignees: [],
    stage: "implement",
    ready: false,
    paired: false,
    conflict: null,
    blockedBy: [],
    session: null,
    claimedWithoutSession: false,
    subIssues: null,
    ...overrides,
  };
}

function board(...cards: ReadonlyArray<HarnessBoardCard>): HarnessBoard {
  return { cards, issueReferencePrefixes: { [REPO]: "#" } };
}

const ALL = { stage: null, query: "" } as const;

function groupOf(view: ReturnType<typeof boardView>, issueId: string) {
  for (const [group, cards] of Object.entries(view.sections)) {
    const found = cards.find((entry) => entry.reference === `#${issueId}`);
    if (found) return { group, tone: found.tone };
  }
  return null;
}

describe("boardView", () => {
  // The harness's own gridTone precedence: a session wins over readiness, readiness over
  // blockers, blockers over a claim, and anything left is held for a human.
  it.each([
    [
      "live session",
      card("1", { session: { state: "idle" }, ready: true }),
      "in-progress",
      "in-flight",
    ],
    ["claim with no session", card("2", { claimedWithoutSession: true }), "in-progress", "claimed"],
    ["ready", card("4", { ready: true }), "ready", "ready"],
    ["ready to pair", card("5", { ready: true, paired: true }), "ready", "ready-paired"],
    [
      "blocked, even while claimed",
      card("6", {
        assignees: ["guti-io"],
        blockedBy: [{ repo: REPO, issueId: "1", title: "Blocker", url: "u" }],
      }),
      "blocked",
      "blocked",
    ],
    ["held for a human", card("7", { stage: "human-held" }), "held", "held"],
  ])("puts a %s card where the harness would", (_name, input, group, tone) => {
    expect(groupOf(boardView(board(input), ALL), input.issueId)).toEqual({ group, tone });
  });

  it("drops an off-grid wayfinder ticket unless the Decision stage is selected", () => {
    const harness = board(
      card("10", { stage: "wayfinder-map", ready: true }),
      card("11", { stage: "wayfinder-ticket", ready: true }),
    );
    const all = boardView(harness, ALL);
    expect(all.grid["wayfinder-ticket"]).toEqual([]);
    expect(groupOf(all, "11")).toBeNull();

    const decisions = boardView(harness, { stage: "wayfinder-ticket", query: "" });
    expect(decisions.grid["wayfinder-ticket"].map((entry) => entry.reference)).toEqual(["#11"]);
    expect(groupOf(decisions, "11")).toEqual({ group: "ready", tone: "ready" });
  });

  it("narrows the cards by stage and search but keeps every stage in the grid", () => {
    const harness = board(
      card("20", { stage: "triage", title: "Fix the stage grid" }),
      card("21", { stage: "implement", title: "Search cards" }),
    );
    const view = boardView(harness, { stage: "implement", query: "fix" });
    expect(Object.values(view.sections).flat()).toEqual([]);
    expect(view.grid.triage.map((entry) => entry.reference)).toEqual(["#20"]);
    expect(
      Object.values(boardView(harness, { stage: null, query: "#21" }).sections)
        .flat()
        .map((entry) => entry.reference),
    ).toEqual(["#21"]);
  });

  it("names blockers by reference and counts a spec's closed tickets", () => {
    const view = boardView(
      board(
        card("30", {
          blockedBy: [{ repo: "guti-io/t3code", issueId: "9", title: "Other repo", url: "u" }],
        }),
        card("31", {
          stage: "unclassified",
          labels: ["spec"],
          subIssues: { total: 5, completed: 3 },
        }),
        card("32", { stage: "wayfinder-map", subIssues: { total: 4, completed: 1 } }),
      ),
      ALL,
    );
    expect(view.sections.blocked[0]?.blockers.map((blocker) => blocker.reference)).toEqual([
      "guti-io/t3code#9",
    ]);
    const spec = view.sections.held[0];
    expect(spec?.stage).toBe("spec");
    expect(spec?.tickets).toEqual({ closed: 3, total: 5 });
    expect(view.sections.held.find((card) => card.reference === "#32")?.tickets).toBeNull();
  });

  // Only ready implement and triage cards: the harness prepares launches for no other stage.
  it.each([
    ["a ready implement card", card("40", { ready: true }), true],
    ["an implement card ready to pair", card("41", { ready: true, paired: true }), true],
    ["a ready triage card", card("42", { stage: "triage", ready: true }), true],
    ["a ready decompose card", card("43", { stage: "decompose", ready: true }), false],
    ["a claimed implement card", card("44", { assignees: ["guti-io"] }), false],
  ])("offers Launch on %s", (_name, input, launchable) => {
    const view = boardView(board(input), ALL);
    expect(Object.values(view.sections).flat()[0]?.launchable).toBe(launchable);
  });
});

describe("isProjectOfRepo", () => {
  it("launches only into a project whose own repository is the card's", () => {
    expect(isProjectOfRepo({ owner: "Guti-IO", name: "workflow-harness" }, REPO)).toBe(true);
    expect(isProjectOfRepo({ owner: "guti-io", name: "t3code" }, REPO)).toBe(false);
    expect(isProjectOfRepo({ owner: "guti-io" }, REPO)).toBe(false);
    expect(isProjectOfRepo(null, REPO)).toBe(false);
  });
});

describe("boardView with T3 Code's linked threads", () => {
  function linked(
    issueId: string,
    ...threads: ReadonlyArray<Partial<LinkedThread>>
  ): ReadonlyMap<string, ReadonlyArray<LinkedThread>> {
    return new Map([
      [
        issueKeyOf({ host: "github.com", repo: REPO, issueId }),
        threads.map((thread, index) => ({
          environmentId: EnvironmentId.make("env"),
          threadId: ThreadId.make(`thread-${index}`),
          status: "working" as const,
          updatedAt: "2026-12-18T00:00:00Z",
          createdPullRequestUrl: null,
          ...thread,
        })),
      ],
    ]);
  }

  function only(view: ReturnType<typeof boardView>) {
    return Object.values(view.sections).flat()[0];
  }

  it("offers nothing for a thread when no thread is linked to the card's issue", () => {
    const view = only(boardView(board(card("50", { ready: true })), ALL, linked("99", {})));
    expect(view?.thread).toBeNull();
    expect(view?.launchable).toBe(true);
  });

  it.each([
    ["working", "working"],
    ["preparing", "working"],
    ["approval", "waiting"],
    ["input", "waiting"],
    ["failed", "waiting"],
    ["waiting", "finished"],
    ["ready", "finished"],
    ["offline", null],
  ] as const)("shows a %s thread as %s", (status, activity) => {
    const view = only(
      boardView(board(card("51", { assignees: ["guti-io"] })), ALL, linked("51", { status })),
    );
    expect(view?.thread?.activity).toBe(activity);
  });

  it("follows the newest linked thread and offers review of the pull request it opened", () => {
    const view = only(
      boardView(
        board(card("52", { assignees: ["guti-io"] })),
        ALL,
        linked(
          "52",
          { threadId: ThreadId.make("old"), updatedAt: "2026-12-01T00:00:00Z", status: "failed" },
          {
            threadId: ThreadId.make("new"),
            updatedAt: "2026-12-18T00:00:00Z",
            status: "ready",
            createdPullRequestUrl: "https://github.com/guti-io/workflow-harness/pull/9",
          },
        ),
      ),
    );
    expect(view?.thread).toMatchObject({
      threadId: "new",
      activity: "finished",
      reviewUrl: "https://github.com/guti-io/workflow-harness/pull/9",
    });
  });

  it("never offers Launch on a ready card whose issue already has a thread", () => {
    expect(
      only(boardView(board(card("53", { ready: true })), ALL, linked("53", {})))?.launchable,
    ).toBe(false);
  });
});
