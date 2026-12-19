import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import { HarnessBoardSchema, type HarnessBoard } from "./BoardPage.logic";

// The harness binds to loopback and must list this page's origin in HARNESS_ALLOWED_ORIGINS.
export const HARNESS_URL = "http://localhost:4319";

const POLL_INTERVAL_MS = 15_000;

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
  | { readonly _tag: "unreachable" }
  | { readonly _tag: "unreadable" };

async function fetchHarnessBoard(signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`${HARNESS_URL}/api/board`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const readBoard = Effect.tryPromise({
  try: fetchHarnessBoard,
  catch: (cause) => new HarnessBoardFetchError({ cause }),
}).pipe(
  Effect.flatMap((json) =>
    decodeHarnessBoard(json).pipe(
      Effect.map((board): HarnessBoardRead => ({ _tag: "loaded", board })),
      // A harness newer than this page (a new stage, say) answers; it is not down.
      Effect.orElseSucceed((): HarnessBoardRead => ({ _tag: "unreadable" })),
    ),
  ),
  Effect.orElseSucceed((): HarnessBoardRead => ({ _tag: "unreachable" })),
);

// Polls only while the Board is mounted; the atom drops its stream when nothing reads it.
export const harnessBoardAtom = Atom.make(
  Stream.fromEffectSchedule(readBoard, Schedule.spaced(POLL_INTERVAL_MS)),
).pipe(Atom.withLabel("harness-board"));

const PreparedLaunchSchema = Schema.Struct({
  branch: Schema.String,
  firstMessage: Schema.String,
  clearedLabels: Schema.Array(Schema.String),
});

export type PreparedLaunch = typeof PreparedLaunchSchema.Type;

const decodePreparedLaunch = Schema.decodeUnknownOption(PreparedLaunchSchema);
const decodeHarnessError = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
);

interface HarnessIssue {
  readonly repo: string;
  readonly issueId: string;
}

async function postToHarness(
  path: string,
  body: unknown,
): Promise<{ readonly ok: boolean; readonly json: unknown } | null> {
  try {
    const response = await fetch(`${HARNESS_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { ok: response.ok, json: await response.json().catch(() => null) };
  } catch {
    return null;
  }
}

function harnessError(json: unknown): string | null {
  return Option.getOrNull(Option.map(decodeHarnessError(json), (body) => body.error.message));
}

export type PrepareLaunchResult =
  | { readonly _tag: "prepared"; readonly prepared: PreparedLaunch }
  | { readonly _tag: "unreachable" }
  | { readonly _tag: "refused"; readonly reason: string | null }
  /** The harness said yes, so the issue may be claimed, but its answer could not be read. */
  | { readonly _tag: "unreadable" };

export async function prepareHarnessLaunch(issue: HarnessIssue): Promise<PrepareLaunchResult> {
  const answer = await postToHarness("/api/prepare-launch", issue);
  if (answer === null) return { _tag: "unreachable" };
  if (!answer.ok) return { _tag: "refused", reason: harnessError(answer.json) };
  return Option.match(decodePreparedLaunch(answer.json), {
    onNone: () => ({ _tag: "unreadable" }),
    onSome: (prepared) => ({ _tag: "prepared", prepared }),
  });
}

/** Hands a claim back; `reason` is the harness's own explanation when it refused. */
export async function releaseHarnessClaim(
  issue: HarnessIssue,
  clearedLabels: ReadonlyArray<string>,
): Promise<
  { readonly released: true } | { readonly released: false; readonly reason: string | null }
> {
  const answer = await postToHarness("/api/release", { ...issue, clearedLabels });
  if (answer?.ok) return { released: true };
  return { released: false, reason: answer === null ? null : harnessError(answer.json) };
}
