import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import { Atom } from "effect/reactivity";

import { environmentThreadShells } from "~/state/threads";

import { linkedThreadsByIssue, type LinkedThreadsByIssue } from "./BoardPage.logic";

// Equal by structure, so a change to a thread no card links to leaves the Board alone.
const linkedThreadsByIssueAtom = Atom.make((get) =>
  linkedThreadsByIssue(get(environmentThreadShells.quietThreadShellsAtom)),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("board-linked-threads"));

export function useLinkedThreadsByIssue(): LinkedThreadsByIssue {
  return useAtomValue(linkedThreadsByIssueAtom);
}
