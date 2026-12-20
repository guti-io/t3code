import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId, IssueTrackerKind, ProjectId, ThreadId } from "@t3tools/contracts";

import {
  boardView,
  isProjectOfRepo,
  linkedThreadsByIssue,
  type BoardThreadShell,
  type HarnessBoard,
  type HarnessBoardCard,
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
const NONE = {};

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
    expect(groupOf(boardView(board(input), ALL, NONE), input.issueId)).toEqual({ group, tone });
  });

  it("drops an off-grid wayfinder ticket unless the Decision stage is selected", () => {
    const harness = board(
      card("10", { stage: "wayfinder-map", ready: true }),
      card("11", { stage: "wayfinder-ticket", ready: true }),
    );
    const all = boardView(harness, ALL, NONE);
    expect(all.grid["wayfinder-ticket"]).toEqual([]);
    expect(groupOf(all, "11")).toBeNull();

    const decisions = boardView(harness, { stage: "wayfinder-ticket", query: "" }, NONE);
    expect(decisions.grid["wayfinder-ticket"].map((entry) => entry.reference)).toEqual(["#11"]);
    expect(groupOf(decisions, "11")).toEqual({ group: "ready", tone: "ready" });
  });

  it("narrows the cards by stage and search but keeps every stage in the grid", () => {
    const harness = board(
      card("20", { stage: "triage", title: "Fix the stage grid" }),
      card("21", { stage: "implement", title: "Search cards" }),
    );
    const view = boardView(harness, { stage: "implement", query: "fix" }, NONE);
    expect(Object.values(view.sections).flat()).toEqual([]);
    expect(view.grid.triage.map((entry) => entry.reference)).toEqual(["#20"]);
    expect(
      Object.values(boardView(harness, { stage: null, query: "#21" }, NONE).sections)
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
      NONE,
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
    const view = boardView(board(input), ALL, NONE);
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
  // Only what resolveThreadListStatus and the Board read; the rest of a shell never matters here.
  function shell(issueId: string, overrides: object = {}): BoardThreadShell {
    return {
      environmentId: EnvironmentId.make("env"),
      id: ThreadId.make(`thread-${issueId}`),
      updatedAt: "2026-12-18T00:00:00Z",
      pullRequests: [],
      issues: [
        {
          tracker: IssueTrackerKind.make("github"),
          host: "github.com",
          scope: REPO,
          key: issueId,
          projectId: ProjectId.make("project"),
          url: `https://github.com/${REPO}/issues/${issueId}`,
          displayKey: `#${issueId}`,
          title: `Issue ${issueId}`,
          source: "manual",
          linkedAt: "2026-12-18T00:00:00Z",
        },
      ],
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
      pendingGuestMessageCount: 0,
      runtime: null,
      blockedOnThreadWait: false,
      remoteWorking: false,
      pendingBackgroundTasks: [],
      source: { pendingRuntimeRequest: null },
      ...overrides,
    } satisfies BoardThreadShell;
  }

  function cardFor(issueId: string, shells: ReadonlyArray<BoardThreadShell>, ready = false) {
    const view = boardView(
      board(card(issueId, ready ? { ready: true } : { assignees: ["guti-io"] })),
      ALL,
      linkedThreadsByIssue(shells),
    );
    return Object.values(view.sections).flat()[0];
  }

  it("offers no thread actions when no thread is linked to the card's issue", () => {
    expect(cardFor("50", [shell("99")], true)).toMatchObject({ thread: null, launchable: true });
  });

  it.each([
    ["a running thread", { runtime: { status: "running" } }, "working"],
    [
      "a running thread blocked on its subagent",
      { runtime: { status: "running" }, blockedOnThreadWait: true },
      "working",
    ],
    [
      "a thread asking for approval",
      { runtime: { status: "running" }, hasPendingApprovals: true },
      "waiting",
    ],
    ["a failed thread", { runtime: { status: "failed" } }, "waiting"],
    ["an idle thread", { runtime: { status: "idle" } }, "finished"],
  ])("reads %s as %s", (_name, overrides, activity) => {
    expect(cardFor("51", [shell("51", overrides)])?.thread?.activity).toBe(activity);
  });

  it("follows the newest linked thread and offers review of a pull request its session opened", () => {
    const pullRequest = (source: string, number: number) => ({
      host: "github.com",
      repository: REPO,
      number,
      url: `https://github.com/${REPO}/pull/${number}`,
      source,
    });
    const view = cardFor("52", [
      shell("52", { id: ThreadId.make("old"), updatedAt: "2026-12-01T00:00:00Z" }),
      shell("52", {
        id: ThreadId.make("new"),
        updatedAt: "2026-12-18T00:00:00Z",
        pullRequests: [pullRequest("manual", 8), pullRequest("agent", 9)],
      }),
    ]);
    expect(view?.thread).toMatchObject({
      threadId: "new",
      reviewUrl: `https://github.com/${REPO}/pull/9`,
    });
  });

  it("offers Launch beside the thread on a ready card, and on a claimed one only the thread", () => {
    expect(cardFor("53", [shell("53")], true)).toMatchObject({
      launchable: true,
      thread: { threadId: "thread-53" },
    });
    expect(cardFor("54", [shell("54")])).toMatchObject({
      launchable: false,
      thread: { threadId: "thread-54" },
    });
  });
});
