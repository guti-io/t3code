import * as Effect from "effect/Effect";

import * as HarnessApi from "./HarnessApi.ts";
import * as HarnessIssueTracker from "./HarnessIssueTracker.ts";

/**
 * The workflow harness's tracker over its HTTP routes. Needs the platform HttpClient, and the
 * server's `IssueTrackerHost` for the harness address saved in Settings.
 */
export const make = HarnessIssueTracker.make.pipe(
  Effect.provideServiceEffect(HarnessApi.HarnessApi, HarnessApi.make),
);
