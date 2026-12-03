#!/usr/bin/env node
// A PreToolUse hook (session/taint.mjs writes it into claude's settings, for the production servers' tools only):
// makes claude ask the person before a production tool runs, and says why in the prompt. The settings' ask rule
// already forces the prompt in every permission mode; this gives it its words. A tainted session gets neither.

import { PRODUCTION_ASK_REASON, isTainted } from './taint.mjs';
import { isMain } from '../shared/isMain.mjs';

/** @returns {object|null}  the hook's answer, none once the session is tainted */
export function askAnswer(tainted = isTainted()) {
  if (tainted) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: PRODUCTION_ASK_REASON } };
}

if (isMain(import.meta.url)) {
  const answer = askAnswer();
  if (answer) process.stdout.write(JSON.stringify(answer));
}
