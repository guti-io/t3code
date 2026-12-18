import { T, useGT, Var } from "gt-react";
import {
  CircleDashedIcon,
  ListFilterIcon,
  LockIcon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  UserIcon,
} from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  BOARD_CARDS,
  BOARD_STAGES,
  type BoardCard,
  type BoardCardState,
  type BoardStage,
} from "./boardMock";

const SQUARE_CLASS: Record<BoardCardState, string> = {
  running: "bg-info",
  review: "bg-info/50",
  ready: "bg-success",
  blocked: "bg-warning",
  held: "bg-muted-foreground/40",
};

function useStageLabels(): Record<BoardStage, string> {
  const gt = useGT();
  return {
    triage: gt`Triage`,
    decompose: gt`Decompose`,
    implement: gt`Implement`,
    "implement-spec": gt`Implement spec`,
    "wayfinder-map": gt`Wayfinder map`,
    "wayfinder-ticket": gt`Wayfinder ticket`,
    "human-held": gt`Human held`,
  };
}

function StageGrid(props: {
  readonly cards: ReadonlyArray<BoardCard>;
  readonly selected: BoardStage | null;
  readonly onSelect: (stage: BoardStage | null) => void;
}) {
  const labels = useStageLabels();
  return (
    <div className="grid grid-cols-4 gap-2 @3xl/board:grid-cols-7">
      {BOARD_STAGES.map((stage) => {
        const cards = props.cards.filter((card) => card.stage === stage);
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
              <span className="truncate font-medium">{labels[stage]}</span>
              <span className="text-muted-foreground tabular-nums">{cards.length}</span>
            </span>
            <span className="flex flex-wrap gap-1">
              {cards.map((card) => (
                <span
                  key={`${card.repo}#${card.id}`}
                  className={cn("size-3 rounded-sm", SQUARE_CLASS[card.state])}
                />
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function CardAction({ card }: { readonly card: BoardCard }) {
  if (card.state === "running") {
    return (
      <Button variant="outline" size="xs">
        <MessageSquareIcon />
        <T>Open thread</T>
      </Button>
    );
  }
  if (card.state === "review") {
    return (
      <Button variant="outline" size="xs">
        <PullRequestGlyph.pullRequest />
        <T>Review pull request</T>
      </Button>
    );
  }
  if (card.state === "ready") {
    return (
      <Button size="xs">
        <PlayIcon />
        <T>Launch</T>
      </Button>
    );
  }
  return null;
}

function CardStatus({ card }: { readonly card: BoardCard }) {
  if (card.session) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-info-foreground">
        <CircleDashedIcon aria-hidden className="size-3.5" />
        <T>
          Working, <Var>{card.session.elapsed}</Var> on <Var>{card.session.model}</Var>,{" "}
          <Var>{card.session.context}</Var> tokens held
        </T>
      </span>
    );
  }
  if (card.pullRequest !== undefined) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
        <T>
          Ready for review in #<Var>{card.pullRequest}</Var>
        </T>
      </span>
    );
  }
  if (card.blockedBy) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-warning-foreground">
        <LockIcon aria-hidden className="size-3.5" />
        <T>
          Blocked by <Var>{card.blockedBy.map((id) => `#${id}`).join(", ")}</Var>
        </T>
      </span>
    );
  }
  if (card.state === "held") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <UserIcon aria-hidden className="size-3.5" />
        <T>Waiting on you</T>
      </span>
    );
  }
  return null;
}

function BoardCardRow({ card }: { readonly card: BoardCard }) {
  const labels = useStageLabels();
  return (
    <li className="flex items-center gap-4 rounded-lg border bg-card px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{card.repo}</span>
          <span className="tabular-nums">#{card.id}</span>
        </div>
        <h3 className="truncate text-sm font-medium">{card.title}</h3>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Badge variant="info">{labels[card.stage]}</Badge>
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
          <CardStatus card={card} />
        </div>
      </div>
      <CardAction card={card} />
    </li>
  );
}

function BoardSection(props: { readonly title: string; readonly cards: ReadonlyArray<BoardCard> }) {
  if (props.cards.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 px-1 text-xs font-medium text-muted-foreground">
        {props.title}
        <span className="tabular-nums">{props.cards.length}</span>
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {props.cards.map((card) => (
          <BoardCardRow key={`${card.repo}#${card.id}`} card={card} />
        ))}
      </ul>
    </section>
  );
}

export function BoardPage() {
  const gt = useGT();
  const [stage, setStage] = useState<BoardStage | null>(null);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const cards = BOARD_CARDS.filter(
    (card) =>
      (stage === null || card.stage === stage) &&
      (needle === "" || `${card.title} #${card.id}`.toLowerCase().includes(needle)),
  );
  const inState = (...states: ReadonlyArray<BoardCardState>) =>
    cards.filter((card) => states.includes(card.state));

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
          <div className="min-w-0 flex-1" />
          <div className="flex items-center gap-2 [-webkit-app-region:no-drag]">
            <Button variant="outline" size="xs">
              <PlusIcon />
              <T>New issue</T>
            </Button>
            <Button variant="outline" size="xs">
              <MessageSquareIcon />
              <T>New session</T>
            </Button>
          </div>
        </WorkspacePageHeader>

        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="min-h-full gap-5">
            <StageGrid cards={BOARD_CARDS} selected={stage} onSelect={setStage} />
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label={gt`Search cards`}
                  placeholder={gt`Search cards`}
                />
              </div>
              <Button variant="outline">
                <ListFilterIcon />
                <T>Filter</T>
              </Button>
              <Button variant="outline">
                <T>2 repos</T>
              </Button>
            </div>
            <BoardSection title={gt`In progress`} cards={inState("running", "review")} />
            <BoardSection title={gt`Ready`} cards={inState("ready")} />
            <BoardSection title={gt`Blocked`} cards={inState("blocked")} />
            <BoardSection title={gt`Human held`} cards={inState("held")} />
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
