import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

import { useQuietThreadShells } from "~/state/entities";

import { issueKeyOf, type LinkedThread, type LinkedThreadsByIssue } from "./BoardPage.logic";

/** Every loaded thread that carries an issue link, by the issue it is linked to. */
export function useLinkedThreadsByIssue(): LinkedThreadsByIssue {
  const shells = useQuietThreadShells();
  const byIssue = new Map<string, LinkedThread[]>();
  for (const shell of shells) {
    if (!shell.issues?.length) continue;
    const thread: LinkedThread = {
      environmentId: shell.environmentId,
      threadId: shell.id,
      status: resolveThreadListStatus(shell),
      updatedAt: shell.updatedAt,
      createdPullRequestUrl:
        shell.pullRequests.find((pullRequest) => pullRequest.source === "created")?.url ?? null,
    };
    for (const issue of shell.issues) {
      if (issue.tracker !== "github") continue;
      const key = issueKeyOf({ host: issue.host, repo: issue.scope, issueId: issue.key });
      byIssue.set(key, [...(byIssue.get(key) ?? []), thread]);
    }
  }
  return byIssue;
}
