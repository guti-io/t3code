/**
 * The workflow harness's own tracker routes (`/api/tracker/...`), reached over plain HTTP at the
 * origin saved in Settings. The harness has no accounts: it answers as its claim user whoever
 * asks, so the origin is the whole credential. Its refusals are written for people and pass
 * through.
 */
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { IssueTrackerKind } from "@t3tools/contracts";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

export const KIND = IssueTrackerKind.make("harness");
const REQUEST_TIMEOUT = "10 seconds";

/**
 * The response shapes below are exactly the harness's, field for field: the tests decode every
 * vendored fixture against them with excess keys refused, so a field the harness adds, drops or
 * renames fails a test here. At runtime extra keys are ignored, so a newer harness still reads.
 */
export const HarnessIssue = Schema.Struct({
  issueId: Schema.String,
  title: Schema.String,
  url: Schema.String,
  labels: Schema.Array(Schema.String),
  assignees: Schema.Array(Schema.String),
  blockedByOpenCount: Schema.NullOr(Schema.Number),
  subIssues: Schema.NullOr(Schema.Struct({ total: Schema.Number, completed: Schema.Number })),
  repo: Schema.String,
  body: Schema.String,
  state: Schema.Literals(["open", "closed"]),
  stateReason: Schema.NullOr(Schema.String),
  parentIssueId: Schema.NullOr(Schema.String),
  externalKey: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
});
export type HarnessIssue = typeof HarnessIssue.Type;

export const HarnessComment = Schema.Struct({
  id: Schema.Number,
  author: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});
export type HarnessComment = typeof HarnessComment.Type;

/** `GET /api/tracker`: the claim user, and the repos whose issues the routes serve. */
export const TrackerResponse = Schema.Struct({
  user: Schema.NullOr(Schema.String),
  repos: Schema.Array(Schema.String),
});
export const IssueResponse = Schema.Struct({ issue: HarnessIssue });
export const IssuesResponse = Schema.Struct({ issues: Schema.Array(HarnessIssue) });
export const CommentsResponse = Schema.Struct({ comments: Schema.Array(HarnessComment) });
export const ErrorResponse = Schema.Struct({
  error: Schema.Struct({ reason: Schema.String, message: Schema.String }),
});

const decodeErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorResponse));

export const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  cause?: unknown,
) =>
  new IssueTrackerError({
    tracker: KIND,
    operation,
    reason,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

/** `localhost:4319` or any page of the harness, as the origin requests go to. */
export function harnessOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
  return url === null || (url.protocol !== "http:" && url.protocol !== "https:")
    ? null
    : url.origin;
}

const toOrigin = (operation: string, credential: IssueTrackerCredential) => {
  const origin = harnessOrigin(credential.fields["origin"] ?? "");
  return origin === null
    ? Effect.fail(
        fail(operation, "unauthenticated", "Enter the harness address, such as localhost:4319."),
      )
    : Effect.succeed(origin);
};

const issuesPath = (repo: string) => `/api/tracker/${encodeURIComponent(repo)}/issues`;

export class HarnessApi extends Context.Service<
  HarnessApi,
  {
    /** The saved origin. Fails when the harness is not connected. */
    readonly origin: Effect.Effect<string, IssueTrackerError>;
    /** Takes the credential so it can vet a new one before it is stored. */
    readonly tracker: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<typeof TrackerResponse.Type, IssueTrackerError>;
    readonly issues: (input: {
      readonly repo: string;
      readonly state?: "open" | "closed" | undefined;
    }) => Effect.Effect<ReadonlyArray<HarnessIssue>, IssueTrackerError>;
    /** `number` is the bare issue number. */
    readonly issue: (input: {
      readonly repo: string;
      readonly number: string;
    }) => Effect.Effect<HarnessIssue, IssueTrackerError>;
    /** Oldest first, every comment the issue has. */
    readonly comments: (input: {
      readonly repo: string;
      readonly number: string;
    }) => Effect.Effect<ReadonlyArray<HarnessComment>, IssueTrackerError>;
  }
>()("@t3tools/issue-tracker-harness/server/HarnessApi") {}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const storedOrigin = (operation: string) =>
    host.credentials.get(KIND).pipe(
      Effect.flatMap(
        Effect.fromOption(() =>
          fail(operation, "unauthenticated", "The harness is not connected on this server."),
        ),
      ),
      Effect.flatMap((credential) => toOrigin(operation, credential)),
    );

  const refusal = Effect.fn("HarnessApi.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, IssueTrackerError> {
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const said = Option.match(decodeErrorBody(body), {
      onNone: () => undefined,
      onSome: (error) => error.error.message.trim() || undefined,
    });
    if (response.status === 404) {
      return yield* fail(
        operation,
        "not-found",
        said ?? "The harness has nothing at that address.",
      );
    }
    return yield* fail(
      operation,
      "failed",
      said ?? `The harness returned HTTP ${response.status}.`,
    );
  });

  const get = Effect.fn("HarnessApi.get")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    request: {
      readonly path: string;
      readonly query?: Readonly<Record<string, string | undefined>>;
      readonly credential?: IssueTrackerCredential | undefined;
    },
  ): Effect.fn.Return<S["Type"], IssueTrackerError, S["DecodingServices"]> {
    yield* Effect.annotateCurrentSpan({ "harness.operation": operation });
    const origin =
      request.credential === undefined
        ? yield* storedOrigin(operation)
        : yield* toOrigin(operation, request.credential);
    const unreachable = (cause: unknown) =>
      fail(operation, "failed", `The harness isn't running at ${origin}.`, cause);
    return yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(
          HttpClientRequest.get(`${origin}${request.path}`, {
            urlParams: Object.entries(request.query ?? {}).flatMap(([key, value]) =>
              value === undefined ? [] : [[key, value] as const],
            ),
          }).pipe(HttpClientRequest.acceptJson),
        )
        .pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(
            operation,
            "failed",
            "The harness answered in a shape this tracker cannot read.",
            cause,
          ),
        ),
      );
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((error) => (Cause.isTimeoutError(error) ? unreachable(error) : error)),
    );
  });

  return HarnessApi.of({
    origin: storedOrigin("origin"),
    tracker: Effect.fn("HarnessApi.tracker")(function* (credential) {
      return yield* get("tracker", TrackerResponse, { path: "/api/tracker", credential });
    }),
    issues: Effect.fn("HarnessApi.issues")(function* ({ repo, state }) {
      const body = yield* get("issues", IssuesResponse, {
        path: issuesPath(repo),
        query: { state },
      });
      return body.issues;
    }),
    issue: Effect.fn("HarnessApi.issue")(function* ({ repo, number }) {
      const body = yield* get("issue", IssueResponse, { path: `${issuesPath(repo)}/${number}` });
      return body.issue;
    }),
    comments: Effect.fn("HarnessApi.comments")(function* ({ repo, number }) {
      const body = yield* get("comments", CommentsResponse, {
        path: `${issuesPath(repo)}/${number}/comments`,
      });
      return body.comments;
    }),
  });
});

export const layer = Layer.effect(HarnessApi, make);
