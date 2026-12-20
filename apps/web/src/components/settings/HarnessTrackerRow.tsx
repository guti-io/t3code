import { useAtomValue } from "@effect/atom-react";
import {
  issueTrackerConnectFailure,
  issueTrackerSummary,
} from "@t3tools/client-runtime/state/issue-trackers";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type {
  EnvironmentId,
  IssueTrackerConnection,
  IssueTrackerConnectionList,
} from "@t3tools/contracts";

import { issueTrackerEnvironment } from "../../state/issueTrackers";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "~/lib/utils";
import { HARNESS_URL } from "../board/harnessBoard";

import { Button } from "../ui/button";
import { Collapsible, CollapsibleContent } from "../ui/collapsible";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";

/** The fork's harness tracker (`@t3tools/issue-tracker-harness`). */
export const HARNESS_TRACKER = "harness";

/**
 * What the harness is sent as its secret. The contract requires one; the harness has no account
 * to sign in to, so its tracker reads only the address and ignores this.
 */
const NO_SECRET = "none";

/**
 * The harness's row in Issue trackers. Where every other tracker asks for a secret, the harness
 * asks only for its address, starting from the origin the Board reads its cards from, so
 * connecting is one click. Fork-only, kept out of `IssueTrackerSettings.tsx` so the weekly
 * upstream merge carries one branch there rather than this whole row.
 */
export function HarnessTrackerRow({
  environmentId,
  tracker,
  bindings,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly tracker: IssueTrackerConnection;
  readonly bindings: IssueTrackerConnectionList["bindings"];
  /** The project pickers, shown once the harness answers. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canEdit = useAtomValue(issueTrackerEnvironment.connect.permissionAtom(environmentId));
  const connect = useAtomCommand(issueTrackerEnvironment.connect, {
    label: `connect ${tracker.displayName}`,
  });
  const field = tracker.credential.fields?.[0];
  const [address, setAddress] = useState(
    (field === undefined ? undefined : tracker.fields?.[field.key]) ?? HARNESS_URL,
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  if (field === undefined) return null;

  const submit = async (connecting: boolean) => {
    if (connecting && !address.trim()) {
      setFailure(gt`Enter the ${{ field: field.label.toLowerCase() }} first.`);
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = await connect({
      environmentId,
      input: {
        tracker: tracker.tracker,
        token: connecting ? NO_SECRET : null,
        ...(connecting ? { fields: { [field.key]: address.trim() } } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success") return;
    setFailure(
      issueTrackerConnectFailure(squashAtomCommandFailure(result)) ?? gt`The request failed.`,
    );
  };

  const inputId = `issue-tracker-${tracker.tracker}-${environmentId}-${field.key}`;
  const usable = tracker.connected && tracker.account !== null;

  return (
    <div className="first:rounded-t-xl last:rounded-b-xl transition-colors hover:bg-muted/20">
      <div className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              aria-hidden
              className={cn(
                "size-2 shrink-0 rounded-full",
                usable ? "bg-success" : "bg-muted-foreground/35",
              )}
            />
            <span className="truncate text-sm font-medium text-foreground">
              {tracker.displayName}
            </span>
            {tracker.workspace ? (
              <span className="truncate text-xs text-muted-foreground">{tracker.workspace}</span>
            ) : null}
          </div>
          <p className="text-xs leading-normal text-muted-foreground/80">
            {tracker.connected && tracker.account === null && tracker.detail
              ? tracker.detail
              : issueTrackerSummary(tracker, bindings, messages)}
          </p>
        </div>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          onClick={() => setIsExpanded((open) => !open)}
          aria-expanded={isExpanded}
          aria-label={gt`Toggle ${{ tracker: tracker.displayName }} details`}
        >
          <ChevronDownIcon
            className={cn("size-3.5 transition-transform", isExpanded && "rotate-180")}
          />
        </Button>
      </div>
      <Collapsible open={isExpanded} onOpenChange={setIsExpanded}>
        <CollapsibleContent keepMounted>
          <fieldset disabled={!canEdit || busy} className="contents">
            <div className="px-3 pb-4 pt-1 sm:px-4">
              <SettingsRow
                title={<label htmlFor={inputId}>{field.label}</label>}
                description={
                  failure ? (
                    <span role="alert" className="block text-destructive">
                      {failure}
                    </span>
                  ) : undefined
                }
                control={
                  <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-72">
                    <Input
                      id={inputId}
                      size="sm"
                      className="min-w-0 flex-1"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={field.placeholder ?? undefined}
                      value={address}
                      onChange={(event) => setAddress(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void submit(true);
                      }}
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void submit(true)}
                    >
                      <T>Connect</T>
                    </Button>
                    {tracker.connected ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost-destructive"
                        onClick={() => void submit(false)}
                        aria-label={gt`Disconnect ${{ tracker: tracker.displayName }}`}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                }
              />
              {usable ? children : null}
            </div>
          </fieldset>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
