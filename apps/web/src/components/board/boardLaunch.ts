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
import { HARNESS_URL, prepareHarnessLaunch, releaseHarnessClaim } from "./harnessBoard";

export type LaunchOutcome =
  | { readonly _tag: "started" }
  | { readonly _tag: "problem"; readonly message: string };

/** A thread that fails to start hands its claim back, so an issue is never left assigned with nothing behind it. */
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
    const refused = (message: string): LaunchOutcome => ({ _tag: "problem", message });
    const own = projects.filter((project) =>
      isProjectOfRepo(project.repositoryIdentity, card.repo),
    );
    const target = resolveIssueLinkTarget({ url: card.url, projects: own });
    if (target === null) {
      return refused(
        gt`Not launched: no T3 Code project is linked to ${{ repo: card.repo }}. Add the repository as a project first.`,
      );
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
      return refused(
        gt`Not launched: ${{ project: project.title }} has no default model. Pick one in its settings first.`,
      );
    }
    const baseBranch = await defaultBranch(environmentId, project.workspaceRoot);
    if (baseBranch === null) {
      return refused(
        gt`Not launched: could not find the default branch of ${{ project: project.title }}.`,
      );
    }

    const issue = { repo: card.repo, issueId: card.issueId };
    const preparation = await prepareHarnessLaunch(issue);
    if (preparation._tag === "unreachable") {
      return refused(gt`Not launched: can't reach the harness at ${{ url: HARNESS_URL }}.`);
    }
    if (preparation._tag === "refused") {
      return refused(
        preparation.reason === null
          ? gt`Not launched: the harness refused the launch.`
          : gt`Not launched: ${{ reason: preparation.reason }}`,
      );
    }

    const giveBack = async (
      reason: string,
      clearedLabels: ReadonlyArray<string>,
    ): Promise<LaunchOutcome> => {
      const release = await releaseHarnessClaim(issue, clearedLabels);
      if (release.released) {
        return refused(gt`Launch failed and the claim was released: ${{ reason }}`);
      }
      return refused(
        release.reason === null
          ? gt`Launch failed and the claim could not be released, so ${{ reference: card.reference }} is still assigned: ${{ reason }}`
          : gt`Launch failed and the claim could not be released, so ${{ reference: card.reference }} is still assigned: ${{ reason }} The harness said: ${{ releaseReason: release.reason }}`,
      );
    };
    if (preparation._tag === "unreadable") {
      return giveBack(gt`the harness sent an answer this page can't read.`, []);
    }
    const prepared = preparation.prepared;

    const threadId = newThreadId();
    const runtimeMode = projectSettings.defaultRuntimeMode;
    const createdAt = new Date().toISOString();
    const startThread = () =>
      startTurn({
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
              title: `${card.reference} ${card.title}`,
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
          },
          createdAt,
        },
      });
    const failure = await startThread().then(
      (started) => (started._tag === "Failure" ? squashAtomCommandFailure(started) : null),
      (cause: unknown) => cause ?? new Error("The thread did not start."),
    );
    if (failure !== null) {
      return giveBack(
        errorDisplayMessage(failure) ?? gt`the thread did not start.`,
        prepared.clearedLabels,
      );
    }

    const link = () =>
      linkIssue({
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
    const firstLink = await link();
    const linked = firstLink._tag === "Success" ? firstLink : await link();
    if (linked._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: gt`The thread started, but linking it to ${{ reference: card.reference }} failed`,
        description: errorDisplayMessage(squashAtomCommandFailure(linked)) ?? undefined,
      });
    }
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    }).catch(() => undefined);
    return { _tag: "started" };
  };
}
