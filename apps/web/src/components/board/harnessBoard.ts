import * as Effect from "effect/Effect";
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
