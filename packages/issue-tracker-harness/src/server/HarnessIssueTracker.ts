/**
 * The workflow harness as an issue tracker. A scope is a harness-tracked repo; a key is `H-<n>`,
 * never a bare number, so it is never read as GitHub numbering. The claim user is the viewer.
 * Sub-issues and blockers stay on the Board. Read-only: every write is declared unsupported.
 */
import * as Effect from "effect/Effect";
import type {
  IssueActor,
  IssueCapabilities,
  IssueComment,
  IssueState,
  IssueViewerPermissions,
  StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts";
import type {
  StandaloneIssueTrackerApi,
  TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";

import * as HarnessApi from "./HarnessApi.ts";

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: HarnessApi.KIND,
  displayName: "Harness",
  // Every harness; the one this server reads is the origin saved in Settings.
  host: "harness",
  scopeNoun: "repo",
  credential: {
    // The harness has no account to sign in to: the address is all a connection needs.
    label: "Harness address",
    helpUrl: null,
    fields: [{ key: "origin", label: "Harness address", placeholder: "http://localhost:4319" }],
  },
};

/**
 * Reactions, templates, events and linked pull requests are things the harness does not keep.
 * Search it does have, but a listing here does not reach it yet. Nothing writes yet either.
 */
const CAPABILITIES: IssueCapabilities = {
  create: false,
  edit: false,
  comment: false,
  labels: false,
  assignees: false,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: false,
  search: false,
};

const READ_ONLY: IssueViewerPermissions = {
  setState: false,
  comment: false,
  edit: false,
  labels: false,
  assignees: false,
};

/** `H-12` or `12`, as the bare number the harness's routes take; null for anything else. */
export function issueNumber(key: string): string | null {
  return /^(?:H-)?([1-9]\d*)$/iu.exec(key.trim())?.[1] ?? null;
}

const displayKey = (number: string) => `H-${number}`;

/**
 * Where the issue is shown on the harness: its dashboard, naming the issue. The harness serves no
 * page of its own per issue, so this is the address `parseIssueUrl` reads a link back from.
 */
export function harnessIssueUrl(origin: string, repo: string, number: string): string {
  const url = new URL("/", origin);
  url.searchParams.set("repo", repo);
  url.searchParams.set("issue", displayKey(number));
  return url.toString();
}

/** A link `harnessIssueUrl` made, keeping the harness's `host:port` as the workspace. */
export function parseHarnessIssueUrl(url: URL) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const repo = url.searchParams.get("repo")?.trim();
  const number = issueNumber(url.searchParams.get("issue") ?? "");
  if (!repo || number === null || !/^H-/iu.test(url.searchParams.get("issue") ?? "")) return null;
  return { host: DESCRIPTOR.host, workspace: url.host, scope: repo, key: displayKey(number) };
}

const actor = (login: string): IssueActor => ({ login, name: null, avatarUrl: null });

/** The Board reads `closed` plus GitHub's own close reasons; so does this. */
function toState(issue: HarnessApi.HarnessIssue): IssueState {
  if (issue.state === "open") return { category: "open", name: "Open" };
  return {
    category: "closed",
    name: issue.stateReason === "not_planned" ? "Closed as not planned" : "Closed",
    ...(issue.stateReason === null ? {} : { closeReason: issue.stateReason }),
  };
}

function toSummary(
  issue: HarnessApi.HarnessIssue,
  origin: string,
  commentCount: number,
): TrackerIssueSummary {
  return {
    key: displayKey(issue.issueId),
    displayKey: displayKey(issue.issueId),
    title: issue.title,
    url: harnessIssueUrl(origin, issue.repo, issue.issueId),
    // The harness records who claimed an issue, not who filed it.
    author: null,
    state: toState(issue),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    closedAt: issue.closedAt,
    assignees: issue.assignees.map(actor),
    labels: issue.labels.map((name) => ({ name, color: null })),
    commentCount,
  };
}

const toComment = (comment: HarnessApi.HarnessComment): IssueComment => ({
  id: String(comment.id),
  author: actor(comment.author),
  body: comment.body,
  createdAt: comment.createdAt,
  url: null,
});

export const make: Effect.Effect<StandaloneIssueTrackerApi, never, HarnessApi.HarnessApi> =
  Effect.gen(function* () {
    const harness = yield* HarnessApi.HarnessApi;

    const requireNumber = (operation: string, key: string) => {
      const number = issueNumber(key);
      return number === null
        ? Effect.fail(
            HarnessApi.fail(operation, "not-found", `${key} is not a harness issue key like H-12.`),
          )
        : Effect.succeed(number);
    };

    /** The claim user; a harness tracking no repo has none, and nothing here to act on. */
    const claimUser = (operation: string, user: string | null) =>
      user === null
        ? Effect.fail(
            HarnessApi.fail(operation, "failed", "The harness tracks no repo of its own yet."),
          )
        : Effect.succeed(user);

    const api: StandaloneIssueTrackerApi = {
      kind: HarnessApi.KIND,
      capabilities: CAPABILITIES,
      standalone: DESCRIPTOR,
      parseIssueUrl: parseHarnessIssueUrl,

      probeCredential: Effect.fn("HarnessIssueTracker.probeCredential")(function* (credential) {
        const { user, repos } = yield* harness.tracker(credential);
        return {
          account: yield* claimUser("probeCredential", user),
          workspace: URL.parse(HarnessApi.harnessOrigin(credential.fields["origin"] ?? "") ?? "")
            ?.host,
          scopes: repos.map((repo) => ({ key: repo, name: repo })),
        };
      }),

      getViewer: () =>
        harness.tracker().pipe(Effect.flatMap(({ user }) => claimUser("getViewer", user))),

      listIssues: Effect.fn("HarnessIssueTracker.listIssues")(function* (input) {
        if (input.involvement === "authored" || input.involvement === "mentioned") {
          return yield* HarnessApi.fail(
            "listIssues",
            "failed",
            "The harness does not record who filed or mentioned an issue.",
          );
        }
        const [origin, issues] = yield* Effect.all(
          [
            harness.origin,
            harness.issues({
              repo: input.scope,
              ...(input.state === "all" ? {} : { state: input.state }),
            }),
          ],
          { concurrency: 2 },
        );
        const viewer = input.involvement === "assigned" ? input.viewer : null;
        const kept = issues
          .filter(
            (issue) =>
              (viewer === null || issue.assignees.includes(viewer)) &&
              (input.assignee === undefined || issue.assignees.includes(input.assignee)) &&
              (input.labels ?? []).every((label) => issue.labels.includes(label)),
          )
          .toSorted((a, b) => {
            const field = input.sort === "created" ? "createdAt" : "updatedAt";
            return b[field].localeCompare(a[field]) || Number(b.issueId) - Number(a.issueId);
          });
        const start = /^\d+$/u.test(input.cursor ?? "") ? Number(input.cursor) : 0;
        const end = start + input.limit;
        return {
          // The listing carries no comments; counting them would be a read per issue.
          items: kept.slice(start, end).map((issue) => toSummary(issue, origin, 0)),
          nextCursor: end < kept.length ? String(end) : null,
        };
      }),

      getIssue: Effect.fn("HarnessIssueTracker.getIssue")(function* (input) {
        const number = yield* requireNumber("getIssue", input.key);
        const [origin, issue, comments, viewer] = yield* Effect.all(
          [
            harness.origin,
            harness.issue({ repo: input.scope, number }),
            harness.comments({ repo: input.scope, number }),
            harness.tracker().pipe(
              Effect.map(({ user }) => user),
              Effect.orElseSucceed(() => null),
            ),
          ],
          { concurrency: 4 },
        );
        return {
          ...toSummary(issue, origin, comments.length),
          body: issue.body,
          viewer,
          viewerPermissions: READ_ONLY,
          // Empty: nothing moves a harness issue from here yet.
          states: [],
          comments: comments.map(toComment),
          // The harness hands over every comment in one read.
          commentsCursor: null,
          events: [],
          linkedPullRequests: [],
        };
      }),

      // `getIssue` never hands over a cursor, so there is never an older page to read.
      getComments: Effect.fn("HarnessIssueTracker.getComments")(function* (input) {
        yield* requireNumber("getComments", input.key);
        return { comments: [], nextCursor: null };
      }),
    };
    return api;
  });
