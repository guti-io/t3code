import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import { HARNESS_STAGES, type HarnessBoard } from "./BoardPage.logic";

// The harness binds to loopback and must list this page's origin in HARNESS_ALLOWED_ORIGINS.
export const HARNESS_URL = "http://localhost:4319";

const POLL_INTERVAL_MS = 15_000;

const HarnessBoardSchema = Schema.Struct({
  cards: Schema.Array(
    Schema.Struct({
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
      blockedBy: Schema.Array(
        Schema.Struct({
          repo: Schema.String,
          issueId: Schema.String,
          title: Schema.String,
          url: Schema.String,
        }),
      ),
      session: Schema.NullOr(
        Schema.Struct({ state: Schema.Literals(["running", "idle", "finished", "resumable"]) }),
      ),
      claimedWithoutSession: Schema.Boolean,
      subIssues: Schema.NullOr(Schema.Struct({ total: Schema.Number, completed: Schema.Number })),
    }),
  ),
  issueReferencePrefixes: Schema.Record(Schema.String, Schema.String),
});

const decodeHarnessBoard = Schema.decodeUnknownEffect(HarnessBoardSchema);

class HarnessBoardFetchError extends Schema.TaggedError<HarnessBoardFetchError>()(
  "HarnessBoardFetchError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read the harness board.";
  }
}

export type HarnessBoardRead =
  | { readonly _tag: "loaded"; readonly board: HarnessBoard }
  | { readonly _tag: "unreachable" };

async function fetchHarnessBoard(signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`${HARNESS_URL}/api/board`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const readBoard = Effect.tryPromise({
  try: fetchHarnessBoard,
  catch: (cause) => new HarnessBoardFetchError({ cause }),
}).pipe(
  Effect.flatMap(decodeHarnessBoard),
  Effect.map((board): HarnessBoardRead => ({ _tag: "loaded", board })),
  Effect.orElseSucceed((): HarnessBoardRead => ({ _tag: "unreachable" })),
);

// Polls only while the Board is mounted; the atom drops its stream when nothing reads it.
export const harnessBoardAtom = Atom.make(
  Stream.fromEffectSchedule(readBoard, Schedule.spaced(POLL_INTERVAL_MS)),
).pipe(Atom.withLabel("harness-board"));
