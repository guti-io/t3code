import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { resolveIssueLinkTarget } from "@t3tools/client-runtime/issue-links";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { DEFAULT_SERVER_SETTINGS, type EnvironmentId } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { newMessageId, newThreadId } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { useProjects } from "~/state/entities";
import { environmentServerConfigsAtom } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { vcsEnvironment } from "~/state/vcs";
import { buildThreadRouteParams } from "~/threadRoutes";
import { toastManager } from "~/components/ui/toast";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import { isProjectOfRepo, type BoardCardView } from "./BoardPage.logic";
import { HARNESS_URL } from "./harnessBoard";

export type LaunchOutcome =
  | { readonly _tag: "started" }
  /** Nothing was claimed: the card can be launched again once the reason is fixed. */
  | { readonly _tag: "refused"; readonly message: string }
  /** The issue was claimed and the thread did not start; `released` says whether the claim was given back. */
  | { readonly _tag: "failed"; readonly message: string; readonly released: boolean };

interface PreparedLaunch {
  readonly branch: string;
  readonly firstMessage: string;
  readonly clearedLabels: ReadonlyArray<string>;
}

async function postToHarness(path: string, body: unknown): Promise<Response> {
  return fetch(`${HARNESS_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function harnessErrorMessage(response: Response): Promise<string | null> {
  const body: unknown = await response.json().catch(() => null);
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" ? message : null;
}

/**
 * Launches a ready card: everything that can fail without side effects is checked first, then the
 * harness claims the issue, then T3 Code starts the thread the way the composer does. A thread that
 * fails to start hands the claim back so the issue is never left assigned with nothing behind it.
 */
export function useBoardLaunch(): (card: BoardCardView) => Promise<LaunchOutcome> {
  const gt = useGT();
  const navigate = useNavigate();
  const projects = useProjects();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const linkIssue = useAtomCommand(threadEnvironment.linkIssue, { reportFailure: false });
  const readRefs = useAtomCommand(vcsEnvironment.readRefs, { reportFailure: false });
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);

  const defaultBranch = async (environmentId: EnvironmentId, cwd: string) => {
    let cursor: number | undefined;
    do {
      const page = await readRefs({
        environmentId,
        input: {
          cwd,
          refKind: "local",
          refresh: cursor === undefined,
          ...(cursor === undefined ? {} : { cursor }),
        },
      });
      if (page._tag !== "Success") return null;
      const found = page.value.refs.find((ref) => ref.isDefault);
      if (found) return found.name;
      cursor = page.value.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return null;
  };

  return async (card) => {
    const own = projects.filter((project) =>
      isProjectOfRepo(project.repositoryIdentity, card.repo),
    );
    const target = resolveIssueLinkTarget({ url: card.url, projects: own });
    if (target === null) {
      return {
        _tag: "refused",
        message: gt`No T3 Code project is linked to ${{ repo: card.repo }}. Add the repository as a project first.`,
      };
    }
    const { project, ref } = target;
    const environmentId = project.environmentId;
    const config = serverConfigs.get(environmentId);
    const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
    const providers = config?.providers ?? [];
    const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
    const modelSelection = resolveNewThreadModelSelection({
      defaultSelection:
        projectSettings.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
      fallbackSelection: settings.fallbackModelSelection ?? null,
      providers,
      settings,
      projectId: project.id,
      now: Date.now(),
    }).selection;
    if (modelSelection === null) {
      return {
        _tag: "refused",
        message: gt`${{ project: project.title }} has no default model. Pick one in its settings first.`,
      };
    }
    const baseBranch = await defaultBranch(environmentId, project.workspaceRoot);
    if (baseBranch === null) {
      return {
        _tag: "refused",
        message: gt`Could not find the default branch of ${{ project: project.title }}.`,
      };
    }

    const prepareResponse = await postToHarness("/api/prepare-launch", {
      repo: card.repo,
      issueId: card.issueId,
    }).catch(() => null);
    if (prepareResponse === null) {
      return { _tag: "refused", message: gt`Can't reach the harness at ${{ url: HARNESS_URL }}.` };
    }
    if (!prepareResponse.ok) {
      return {
        _tag: "refused",
        message:
          (await harnessErrorMessage(prepareResponse)) ?? gt`The harness refused the launch.`,
      };
    }
    const prepared = (await prepareResponse.json()) as PreparedLaunch;

    const threadId = newThreadId();
    const title = `${card.reference} ${card.title}`;
    const runtimeMode = projectSettings.defaultRuntimeMode;
    const createdAt = new Date().toISOString();
    const started = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: prepared.firstMessage,
          attachments: [],
        },
        modelSelection,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title,
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: prepared.branch,
            worktreePath: null,
            createdAt,
          },
          prepareWorktree: {
            projectCwd: project.workspaceRoot,
            baseBranch,
            branch: prepared.branch,
            startFromOrigin: true,
            requireWorktree: true,
          },
          runSetupScript: true,
        },
        createdAt,
      },
    });

    if (started._tag === "Failure") {
      const message =
        errorDisplayMessage(squashAtomCommandFailure(started)) ?? gt`The thread did not start.`;
      const releaseResponse = await postToHarness("/api/release", {
        repo: card.repo,
        issueId: card.issueId,
        clearedLabels: prepared.clearedLabels,
      }).catch(() => null);
      return { _tag: "failed", message, released: releaseResponse?.ok === true };
    }

    // The thread is running; a missing link is worth knowing but not worth stopping it over.
    const linked = await linkIssue({
      environmentId,
      input: {
        threadId,
        ...ref,
        host: ref.host ?? new URL(card.url).host,
        url: card.url,
        displayKey: card.reference,
        title: card.title,
        source: "manual",
      },
    });
    if (linked._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`The thread started, but linking it to ${{ reference: card.reference }} failed`,
        description: errorDisplayMessage(squashAtomCommandFailure(linked)) ?? undefined,
      });
    }
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
    return { _tag: "started" };
  };
}
