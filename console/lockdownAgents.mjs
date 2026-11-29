// Which agents a lockdown can hold, by whether the console can keep their model calls inside it. A locked session's
// network reaches the console and little else, so an agent whose model calls go to its provider directly cannot work in
// one: it would be locked out of the model. Where the console cannot keep them inside, the level is refused for that agent,
// never given with the agent cut off, and never by letting the agent out.
//
//   claude        its calls go through the console's Anthropic proxy once locked (session/bin/claude), whichever token it had
//   codex         through the console's OpenAI proxy on the team's key; with its owner's own Codex sign-in it calls OpenAI
//                 directly, which the console cannot carry
//   antigravity   through the console's Gemini proxy on the team's key; with its owner's own Google login, directly
//   grok, opencode  directly to xAI or the provider, on the owner's own sign-in: no team credential, nothing to carry them

import agents from '../shared/agents.cjs';

/**
 * @param {{agent: string, ownSignIn?: boolean}} args  `ownSignIn`: the session runs on its owner's own sign-in for the
 *   agent (saved before it starts, or handed to it when it did)
 * @returns {{ok: true}|{ok: false, why: string}}
 */
export function lockdownAgent({ agent, ownSignIn = false }) {
  const product = agents.agent(agent).product;
  if (agent === 'claude') return { ok: true };
  if (agent === 'codex') {
    return ownSignIn
      ? { ok: false, why: 'Codex runs on your own Codex sign-in and calls OpenAI directly, which a lockdown cuts off: remove the sign-in on My settings to run it on the team\'s key, through the console' }
      : { ok: true };
  }
  if (agent === 'antigravity') {
    return ownSignIn
      ? { ok: false, why: 'Antigravity CLI runs on your own Google login and calls Google directly, which a lockdown cuts off: remove the login on My settings to run it on the team\'s Gemini key, through the console' }
      : { ok: true };
  }
  return { ok: false, why: `${product} calls its provider directly on your own sign-in, and the console has no way to carry those calls inside a lockdown, so it cannot be locked down` };
}

/**
 * @param {object} session  as the fleet keeps it
 * @param {{codexAuth?: {set: boolean}, agentAuth?: Record<string, {set: boolean}>}|null} [ownerView]  its owner's My settings
 * @returns {boolean}  whether the session runs on its owner's own sign-in for its agent
 */
export function runsOnOwnSignIn(session, ownerView = null) {
  const agent = agents.agentOfSession(session);
  const given = session.credentialsGiven;
  if (given) return agent === 'codex' ? Boolean(given.codex) : Boolean(given.agent);
  if (!session.owner) return false;
  return agent === 'codex' ? Boolean(ownerView?.codexAuth?.set) : Boolean(ownerView?.agentAuth?.[agent]?.set);
}
