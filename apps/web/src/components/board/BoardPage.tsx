import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  LockIcon,
  MessageCircleQuestionIcon,
  MessagesSquareIcon,
  RocketIcon,
  UserIcon,
} from "lucide-react";
import { useState, type MouseEvent } from "react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { buildThreadRouteParams } from "~/threadRoutes";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  boardView,
  HARNESS_STAGES,
  type BoardCardView,
  type BoardView,
  type CardThread,
  type ThreadActivity,
  type CardStatus,
  type CardTone,
  type HarnessStage,
} from "./BoardPage.logic";
import { useBoardLaunch } from "./boardLaunch";
import { useLinkedThreadsByIssue } from "./boardThreads";
import { HARNESS_URL, harnessBoardAtom } from "./harnessBoard";

const SQUARE_CLASS: Record<CardTone, string> = {
  "in-flight": "bg-info",
  claimed: "bg-info/50",
  ready: "bg-success",
  "ready-paired": "bg-success/50",
  blocked: "bg-warning",
  held: "bg-muted-foreground/40",
};

function useStageLabels(): Record<HarnessStage | "spec", string> {
  const gt = useGT();
  return {
    triage: gt`Triage`,
    implement: gt`Implement`,
    decompose: gt`Decompose`,
    "implement-spec": gt`Implement spec`,
    "wayfinder-map": gt({ context: "noun, workflow stage: a map of tickets" })`Map`,
    "wayfinder-ticket": gt({ context: "noun, workflow stage" })`Decision`,
    "human-held": gt`Held for a human`,
    unclassified: gt`No stage`,
    spec: gt`Spec`,
  };
}

function useToneLabels(): Record<CardTone, string> {
  const gt = useGT();
  return {
    ready: gt({ context: "issue state" })`Ready`,
    "ready-paired": gt`Ready to pair`,
    "in-flight": gt`Live session`,
    claimed: gt({ context: "issue state, someone took it" })`Claimed`,
    blocked: gt({ context: "issue state" })`Blocked`,
    held: gt`Held for a human`,
  };
}

function useStatusLabels(): Record<CardStatus, string> {
  const gt = useGT();
  return {
    running: gt({ context: "agent session state" })`Running`,
    idle: gt`Waiting on your answer`,
    finished: gt`Ready for review`,
    resumable: gt({ context: "agent session state" })`Stopped`,
    claimed: gt({ context: "issue state, someone took it" })`Claimed`,
    ready: gt`Ready to start`,
    "ready-paired": gt`Ready to pair`,
  };
}

function StageGrid(props: {
  readonly grid: BoardView["grid"];
  readonly selected: HarnessStage | null;
  readonly onSelect: (stage: HarnessStage | null) => void;
}) {
  const gt = useGT();
  const stageLabels = useStageLabels();
  const toneLabels = useToneLabels();
  return (
    <div className="grid grid-cols-2 gap-2 @xl/board:grid-cols-4">
      {HARNESS_STAGES.map((stage) => {
        const cards = props.grid[stage];
        const selected = props.selected === stage;
        return (
          <button
            key={stage}
            type="button"
            aria-pressed={selected}
            onClick={() => props.onSelect(selected ? null : stage)}
            className={cn(
              "flex min-h-16 flex-col gap-2 rounded-lg border bg-card px-3 py-2 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              selected && "border-ring",
            )}
          >
            <span className="flex items-baseline justify-between gap-2 text-xs">
              <span className="min-w-0 font-medium leading-tight">{stageLabels[stage]}</span>
              <span className="text-muted-foreground tabular-nums">{cards.length}</span>
            </span>
            <span className="flex flex-wrap gap-1">
              {cards.map((card) => (
                <span
                  key={card.key}
                  role="img"
                  aria-label={gt`${{ reference: card.reference }} ${{ title: card.title }}: ${{ tone: toneLabels[card.tone] }}`}
                  className={cn("size-3 rounded-sm", SQUARE_CLASS[card.tone])}
                />
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ToneLegend() {
  const toneLabels = useToneLabels();
  return (
    <ul className="m-0 -mt-3 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-muted-foreground">
      {(Object.keys(SQUARE_CLASS) as CardTone[]).map((tone) => (
        <li key={tone} className="flex items-center gap-1.5">
          <span aria-hidden className={cn("size-2.5 rounded-sm", SQUARE_CLASS[tone])} />
          {toneLabels[tone]}
        </li>
      ))}
    </ul>
  );
}

function CardStatusLine({ card }: { readonly card: BoardCardView }) {
  const statusLabels = useStatusLabels();
  return (
    <>
      {card.status !== null ? (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CircleDashedIcon aria-hidden className="size-3.5" />
          {statusLabels[card.status]}
        </span>
      ) : null}
      {card.tone === "held" ? (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <UserIcon aria-hidden className="size-3.5" />
          <T>Held for a human</T>
        </span>
      ) : null}
      {card.blockers.length > 0 ? (
        <span className="flex items-center gap-1.5 text-xs text-warning-foreground">
          <LockIcon aria-hidden className="size-3.5" />
          <span>
            <T>
              Blocked by{" "}
              <Var>
                {card.blockers.map((blocker, index) => (
                  <span key={blocker.reference}>
                    {index > 0 ? ", " : null}
                    <a href={blocker.url} target="_blank" rel="noreferrer" className="underline">
                      {blocker.reference}
                    </a>
                  </span>
                ))}
              </Var>
            </T>
          </span>
        </span>
      ) : null}
    </>
  );
}

const ACTIVITY_LOOK: Record<
  ThreadActivity,
  { readonly icon: typeof CircleDotIcon; readonly className: string }
> = {
  working: { icon: CircleDotIcon, className: "text-info-foreground" },
  waiting: { icon: MessageCircleQuestionIcon, className: "font-medium text-warning-foreground" },
  finished: { icon: CircleCheckIcon, className: "text-success-foreground" },
};

function useActivityLabels(): Record<ThreadActivity, string> {
  const gt = useGT();
  return {
    working: gt`Thread working`,
    waiting: gt`Thread waiting on you`,
    finished: gt`Thread finished`,
  };
}

function ThreadActivityLine({ activity }: { readonly activity: ThreadActivity }) {
  const labels = useActivityLabels();
  const { icon: Icon, className } = ACTIVITY_LOOK[activity];
  return (
    <span className={cn("flex items-center gap-1.5 text-xs", className)}>
      <Icon aria-hidden className="size-3.5" />
      {labels[activity]}
    </span>
  );
}

/** Kept by card above the sections, so a poll that moves the card while it launches keeps the message. */
interface CardLaunch {
  readonly pending: boolean;
  readonly problem: string | null;
}

interface CardControls {
  readonly launches: ReadonlyMap<string, CardLaunch>;
  readonly onLaunch: (card: BoardCardView) => void;
  readonly onOpenThread: (thread: CardThread) => void;
  readonly onReviewPullRequest: (event: MouseEvent<HTMLElement>, thread: CardThread) => void;
}

function LaunchButton(props: { readonly pending: boolean; readonly onLaunch: () => void }) {
  return (
    <Button
      size="compact"
      variant="outline"
      className="shrink-0"
      disabled={props.pending}
      onClick={props.onLaunch}
    >
      {props.pending ? <Spinner aria-hidden /> : <RocketIcon aria-hidden />}
      <T>Launch</T>
    </Button>
  );
}

function BoardCardRow({
  card,
  launches,
  onLaunch,
  onOpenThread,
  onReviewPullRequest,
}: { readonly card: BoardCardView } & CardControls) {
  const stageLabels = useStageLabels();
  const launch = launches.get(card.key);
  const thread = card.thread;
  return (
    <li className="flex items-center gap-4 rounded-lg border bg-card px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{card.repo}</span>
          <a
            href={card.url}
            target="_blank"
            rel="noreferrer"
            className="tabular-nums hover:underline"
          >
            {card.reference}
          </a>
        </div>
        <h3 className="truncate text-sm font-medium">{card.title}</h3>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Badge variant="info">{stageLabels[card.stage]}</Badge>
          {card.labels.map((label) => (
            <Badge key={label} variant="outline">
              {label}
            </Badge>
          ))}
          {card.tickets ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              <T>
                <Var>{card.tickets.closed}</Var> of <Var>{card.tickets.total}</Var> tickets closed
              </T>
            </span>
          ) : null}
          <CardStatusLine card={card} />
          {thread?.activity ? <ThreadActivityLine activity={thread.activity} /> : null}
        </div>
        {launch?.problem ? (
          <p className="flex items-start gap-1.5 text-xs text-destructive-foreground">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {launch.problem}
          </p>
        ) : null}
      </div>
      {card.launchable || thread ? (
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          {card.launchable ? (
            <LaunchButton pending={launch?.pending ?? false} onLaunch={() => onLaunch(card)} />
          ) : null}
          {thread ? (
            <Button size="compact" variant="outline" onClick={() => onOpenThread(thread)}>
              <MessagesSquareIcon aria-hidden />
              <T>Open thread</T>
            </Button>
          ) : null}
          {thread?.reviewUrl ? (
            <Button
              size="compact"
              variant="outline"
              onClick={(event) => onReviewPullRequest(event, thread)}
            >
              <PullRequestGlyph.pullRequest aria-hidden />
              <T>Review pull request</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function BoardSection(
  props: {
    readonly title: string;
    readonly cards: ReadonlyArray<BoardCardView>;
  } & CardControls,
) {
  if (props.cards.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 px-1 text-xs font-medium text-muted-foreground">
        {props.title}
        <span className="tabular-nums">{props.cards.length}</span>
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {props.cards.map((card) => (
          <BoardCardRow
            key={card.key}
            card={card}
            launches={props.launches}
            onLaunch={props.onLaunch}
            onOpenThread={props.onOpenThread}
            onReviewPullRequest={props.onReviewPullRequest}
          />
        ))}
      </ul>
    </section>
  );
}

function BoardContent() {
  const gt = useGT();
  const read = AsyncResult.getOrElse(useAtomValue(harnessBoardAtom), () => null);
  const [stage, setStage] = useState<HarnessStage | null>(null);
  const [query, setQuery] = useState("");
  const launch = useBoardLaunch();
  const [launches, setLaunches] = useState<ReadonlyMap<string, CardLaunch>>(new Map());
  const setLaunch = (key: string, next: CardLaunch) =>
    setLaunches((current) => new Map(current).set(key, next));
  const onLaunch = async (card: BoardCardView) => {
    setLaunch(card.key, { pending: true, problem: null });
    const outcome = await launch(card);
    setLaunch(card.key, {
      pending: false,
      problem: outcome._tag === "problem" ? outcome.message : null,
    });
  };
  const threads = useLinkedThreadsByIssue();
  const navigate = useNavigate();
  const openPrLink = useOpenPrLink();
  const threadRefOf = (thread: CardThread) => scopeThreadRef(thread.environmentId, thread.threadId);
  const openThread = (thread: CardThread) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRefOf(thread)),
    });
  const controls: CardControls = {
    launches,
    onLaunch: (card) => void onLaunch(card),
    onOpenThread: openThread,
    // The review opens beside its thread, as the sidebar's pull request chip does.
    onReviewPullRequest: (event, thread) => {
      if (thread.reviewUrl && openPrLink(event, thread.reviewUrl, threadRefOf(thread))) {
        openThread(thread);
      }
    },
  };

  if (read === null) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Reading the harness board…</T>
      </p>
    );
  }
  if (read._tag === "unreadable") {
    return (
      <p className="text-sm text-muted-foreground">
        <T>
          The harness at <Var>{HARNESS_URL}</Var> sent a board this page can&apos;t read. Update the
          fork to match the harness.
        </T>
      </p>
    );
  }
  if (read._tag === "unreachable") {
    return (
      <p className="text-sm text-muted-foreground">
        <T>
          Can&apos;t reach the harness at <Var>{HARNESS_URL}</Var>. Check that it is running and
          lists this page&apos;s address in <Var>HARNESS_ALLOWED_ORIGINS</Var>.
        </T>
      </p>
    );
  }

  const view = boardView(read.board, { stage, query }, threads);
  return (
    <>
      <StageGrid grid={view.grid} selected={stage} onSelect={setStage} />
      <ToneLegend />
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label={gt`Search cards`}
        placeholder={gt`Search cards`}
      />
      <BoardSection {...controls} title={gt`In progress`} cards={view.sections["in-progress"]} />
      <BoardSection
        {...controls}
        title={gt({ context: "heading, issues ready to start" })`Ready`}
        cards={view.sections.ready}
      />
      <BoardSection
        {...controls}
        title={gt({ context: "heading, blocked issues" })`Blocked`}
        cards={view.sections.blocked}
      />
      <BoardSection {...controls} title={gt`Human held`} cards={view.sections.held} />
    </>
  );
}

export function BoardPage() {
  const gt = useGT();
  return (
    <SidebarInset
      {...workspaceAreaProps("board", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="@container/board flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Board breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="page title, the board of issues by workflow stage">Board</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>

        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="min-h-full gap-5">
            <BoardContent />
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
