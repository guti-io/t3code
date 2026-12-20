// oxlint-disable effecttsgo/node-builtin-import -- reads the vendored fixtures off disk, synchronously, before any Effect runs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { IssueTrackerCredential } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as HarnessApi from "./HarnessApi.ts";
import * as HarnessIssueTracker from "./HarnessIssueTracker.ts";

/**
 * The harness's own responses, vendored from its route tests' fixtures
 * (`test/fixtures/tracker-http/` in the workflow harness). Re-vendor by copying that directory's
 * files of the same name over these; never edit one by hand.
 */
const FIXTURES = NodePath.join(import.meta.dirname, "fixtures");
const fixture = (name: string): unknown =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(FIXTURES, `${name}.json`), "utf8"));

/** The repo the harness's fixtures were captured in. */
const REPO = "wildstar-emu";
const ORIGIN = "http://localhost:4319";
const STORED: IssueTrackerCredential = { token: "harness", fields: { origin: ORIGIN } };

/** What each route answers, by `METHOD /path`, the way the running harness would. */
const HARNESS: Record<string, () => Response> = {
  "GET /api/tracker": () => Response.json(fixture("tracker")),
  [`GET /api/tracker/${REPO}/issues`]: () => Response.json(fixture("issues")),
  [`GET /api/tracker/${REPO}/issues/1`]: () => Response.json(fixture("issue")),
  [`GET /api/tracker/${REPO}/issues/1/comments`]: () => Response.json(fixture("comments")),
  [`GET /api/tracker/${REPO}/issues/99`]: () =>
    Response.json(fixture("unknown-issue-read"), { status: 404 }),
  [`GET /api/tracker/${REPO}/issues/99/comments`]: () =>
    Response.json(fixture("unknown-issue-read"), { status: 404 }),
  "GET /api/tracker/guti-io%2Falpha/issues": () =>
    Response.json(fixture("unknown-repo"), { status: 404 }),
};

interface Seen {
  readonly origin: string;
  readonly path: string;
  readonly query: URLSearchParams;
}

function fakeHarness(
  options: {
    readonly answers?: Record<string, () => Response>;
    readonly stored?: IssueTrackerCredential | null;
    /** The harness is not running: every request fails before it is answered. */
    readonly down?: boolean;
  } = {},
) {
  const answers = options.answers ?? HARNESS;
  const requests: Seen[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const url = new URL(request.url);
      for (const [key, value] of request.urlParams.params) {
        if (typeof value === "string") url.searchParams.append(key, value);
      }
      requests.push({ origin: url.origin, path: url.pathname, query: url.searchParams });
      if (options.down) {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "ECONNREFUSED" }),
          }),
        );
      }
      const answer = answers[`${request.method} ${url.pathname}`];
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          answer?.() ?? new Response("404 Not Found", { status: 404 }),
        ),
      );
    }),
  );
  const stored = options.stored === undefined ? STORED : options.stored;
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeed(Option.fromNullishOr(stored)) },
    }),
  );
  const tracker = HarnessIssueTracker.make.pipe(
    Effect.provide(HarnessApi.layer.pipe(Layer.provide(Layer.merge(http, host)))),
  );
  return { tracker, requests };
}

const target = { cwd: "/w/wildstar-emu", host: "harness", scope: REPO };
const listInput = {
  ...target,
  state: "all",
  involvement: "all",
  limit: 50,
  sort: "updated",
} as const;

describe("connecting", () => {
  it.effect("names the claim user as the account and the harness-tracked repos as scopes", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeHarness({ stored: null });
      const api = yield* tracker;
      const probe = yield* api.probeCredential({
        token: "harness",
        fields: { origin: "localhost:4319" },
      });
      expect(probe).toEqual({
        account: "operator",
        workspace: "localhost:4319",
        scopes: [{ key: REPO, name: REPO }],
      });
      // The address typed into the form, not anything stored.
      expect(requests.map((seen) => `${seen.origin}${seen.path}`)).toEqual([
        `${ORIGIN}/api/tracker`,
      ]);
    }),
  );

  it.effect("asks only for the harness address", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      expect(api.standalone.tracker).toBe("harness");
      expect(api.standalone.credential.fields?.map((field) => field.key)).toEqual(["origin"]);
    }),
  );

  it.effect("refuses an address that is not one", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const error = yield* api
        .probeCredential({ token: "harness", fields: { origin: "ftp://somewhere" } })
        .pipe(Effect.flip);
      expect(error.reason).toBe("unauthenticated");
      expect(error.detail).toContain("harness address");
    }),
  );

  it.effect("says the harness isn't running when nothing answers", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness({ down: true }).tracker;
      const error = yield* api.probeCredential(STORED).pipe(Effect.flip);
      expect(error.reason).toBe("failed");
      expect(error.detail).toBe("The harness isn't running at http://localhost:4319.");
    }),
  );

  it.effect("reads the claim user as the viewer", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      expect(yield* api.getViewer({ cwd: target.cwd, host: target.host })).toBe("operator");
    }),
  );

  it.effect("reports a harness tracker that was never connected", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness({ stored: null }).tracker;
      const error = yield* api.getViewer({ cwd: target.cwd, host: target.host }).pipe(Effect.flip);
      expect(error.reason).toBe("unauthenticated");
    }),
  );
});

describe("opening an issue", () => {
  it.effect("shows it as H-<n> with what the Board shows", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeHarness();
      const api = yield* tracker;
      const detail = yield* api.getIssue({ ...target, key: "H-1" });
      expect(detail).toEqual({
        key: "H-1",
        displayKey: "H-1",
        title: "Fix the thing",
        url: "http://localhost:4319/?repo=wildstar-emu&issue=H-1",
        author: null,
        state: { category: "open", name: "Open" },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        closedAt: null,
        assignees: [{ login: "operator", name: null, avatarUrl: null }],
        labels: [{ name: "ready-for-agent", color: null }],
        commentCount: 1,
        body: "The body.",
        viewer: "operator",
        viewerPermissions: {
          setState: false,
          comment: false,
          edit: false,
          labels: false,
          assignees: false,
        },
        states: [],
        comments: [
          {
            id: "1",
            author: { login: "operator", name: null, avatarUrl: null },
            body: "Picking this up.",
            createdAt: "2026-01-01T00:00:00.000Z",
            url: null,
          },
        ],
        commentsCursor: null,
        events: [],
        linkedPullRequests: [],
      });
      // The bare number on the wire, which is what the harness's routes take.
      expect(requests.map((seen) => seen.path)).toContain(`/api/tracker/${REPO}/issues/1`);
    }),
  );

  it.effect("reads a bare number as the same H-<n> issue", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      expect((yield* api.getIssue({ ...target, key: "1" })).displayKey).toBe("H-1");
    }),
  );

  it.effect("passes on the harness's own words for an issue it does not have", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const error = yield* api.getIssue({ ...target, key: "H-99" }).pipe(Effect.flip);
      expect(error.reason).toBe("not-found");
      expect(error.detail).toBe("No issue H-99 in wildstar-emu.");
    }),
  );

  it.effect("refuses a key that is not a harness issue's", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeHarness();
      const api = yield* tracker;
      const error = yield* api.getIssue({ ...target, key: "ENG-1" }).pipe(Effect.flip);
      expect(error.reason).toBe("not-found");
      expect(requests).toEqual([]);
    }),
  );

  it.effect("says the harness isn't running rather than showing an empty issue", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness({ down: true }).tracker;
      const error = yield* api.getIssue({ ...target, key: "H-1" }).pipe(Effect.flip);
      expect(error.reason).toBe("failed");
      expect(error.detail).toBe("The harness isn't running at http://localhost:4319.");
    }),
  );

  it.effect("has no older comments to page through", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      expect(yield* api.getComments({ ...target, key: "H-1", cursor: "50" })).toEqual({
        comments: [],
        nextCursor: null,
      });
    }),
  );

  it.effect("reads its own link back", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const { url } = yield* api.getIssue({ ...target, key: "H-1" });
      expect(api.parseIssueUrl(new URL(url))).toEqual({
        host: "harness",
        workspace: "localhost:4319",
        scope: REPO,
        key: "H-1",
      });
      expect(api.parseIssueUrl(new URL("http://localhost:4319/?repo=x&issue=12"))).toBeNull();
    }),
  );
});

describe("listing", () => {
  it.effect("names a closed issue's state the way the harness closed it", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const page = yield* api.listIssues(listInput);
      expect(page.items.map((item) => [item.displayKey, item.state])).toEqual([
        ["H-2", { category: "closed", name: "Closed as not planned", closeReason: "not_planned" }],
        ["H-1", { category: "open", name: "Open" }],
      ]);
      expect(page.nextCursor).toBeNull();
    }),
  );

  it.effect("keeps only the viewer's issues when asked for what is assigned", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const page = yield* api.listIssues({
        ...listInput,
        involvement: "assigned",
        viewer: "operator",
      });
      expect(page.items.map((item) => item.displayKey)).toEqual(["H-1"]);
    }),
  );

  it.effect("pages past the limit", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const first = yield* api.listIssues({ ...listInput, limit: 1 });
      const second = yield* api.listIssues({
        ...listInput,
        limit: 1,
        cursor: first.nextCursor ?? undefined,
      });
      expect([first.nextCursor, second.nextCursor]).toEqual(["1", null]);
      expect(second.items.map((item) => item.displayKey)).toEqual(["H-1"]);
    }),
  );

  it.effect("reports who filed an issue as something the harness does not keep", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const error = yield* api
        .listIssues({ ...listInput, involvement: "authored", viewer: "operator" })
        .pipe(Effect.flip);
      expect(error.detail).toContain("does not record");
    }),
  );

  it.effect("refuses a repo the harness does not track", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      const error = yield* api
        .listIssues({ ...listInput, scope: "guti-io/alpha" })
        .pipe(Effect.flip);
      expect(error.reason).toBe("not-found");
      expect(error.detail).toBe("guti-io/alpha is not a harness-tracked repo.");
    }),
  );
});

describe("what the harness does not have", () => {
  it.effect("is reported unsupported, with nothing behind it", () =>
    Effect.gen(function* () {
      const api = yield* fakeHarness().tracker;
      expect(api.capabilities).toEqual({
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
      });
      for (const write of [
        "create",
        "comment",
        "update",
        "setState",
        "setReaction",
        "listTemplates",
        "listCandidates",
      ]) {
        expect(api).not.toHaveProperty(write);
      }
    }),
  );
});

/**
 * The drift guard. Each vendored fixture must decode against the shape this tracker reads, with
 * no field missing and none left over, so re-vendoring a response the harness has changed fails
 * here instead of misreading an issue at runtime.
 */
describe("the vendored fixtures", () => {
  const SHAPES: Record<string, Schema.Top> = {
    tracker: HarnessApi.TrackerResponse,
    issue: HarnessApi.IssueResponse,
    issues: HarnessApi.IssuesResponse,
    comments: HarnessApi.CommentsResponse,
    "unknown-issue-read": HarnessApi.ErrorResponse,
    "unknown-repo": HarnessApi.ErrorResponse,
  };
  const exactly = (shape: Schema.Top, value: unknown) =>
    Schema.decodeUnknownExit(shape as Schema.Codec<unknown, unknown>, {
      onExcessProperty: "error",
    })(value);

  it("are every one a shape this tracker reads", () => {
    const vendored = NodeFS.readdirSync(FIXTURES).map((file) => file.replace(/\.json$/u, ""));
    expect(vendored.toSorted()).toEqual(Object.keys(SHAPES).toSorted());
  });

  it.each(Object.entries(SHAPES))("%s matches the tracker's shape exactly", (name, shape) => {
    expect(exactly(shape, fixture(name))._tag).toBe("Success");
  });

  it("fail when the harness adds, drops or renames a field", () => {
    const { issue } = fixture("issue") as { issue: Record<string, unknown> };
    const { body: _dropped, ...withoutBody } = issue;
    for (const drifted of [
      { ...issue, author: "operator" },
      withoutBody,
      { ...withoutBody, description: issue["body"] },
    ]) {
      expect(exactly(HarnessApi.IssueResponse, { issue: drifted })._tag).toBe("Failure");
    }
  });

  /**
   * With a harness checkout at hand (`HARNESS_REPO=/path/to/workflow-harness`), each vendored copy
   * must also hold exactly what the harness's current one does. Compared as JSON, because this
   * repo's formatter rewraps the vendored files.
   */
  it.skipIf(process.env["HARNESS_REPO"] === undefined)("match the harness's own copies", () => {
    const theirs = NodePath.join(process.env["HARNESS_REPO"]!, "test", "fixtures", "tracker-http");
    for (const name of Object.keys(SHAPES)) {
      expect(fixture(name), name).toEqual(
        JSON.parse(NodeFS.readFileSync(NodePath.join(theirs, `${name}.json`), "utf8")),
      );
    }
  });
});
