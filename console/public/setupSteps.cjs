// What is left before My Woodshed's New session works, for the setup card. One file for the pages (a script that sets
// `WoodshedSetup`, before common.js) and the tests (required), as logins.cjs is, so the rules have a test.
(function (root, factory) {
  const setup = factory();
  if (typeof module === 'object' && module.exports) module.exports = setup;
  else root.WoodshedSetup = setup;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  /**
   * What is left before New session works: a Claude token or any agent's sign-in, which is the person's to do, and the
   * databases, which the console makes by itself once either is saved. They are progress while they copy, and `todo` when the copy failed
   * or never started, which is when the card gives them a button. An `optional` step is offered and never holds New
   * session back.
   * @returns {{key: string, label: string, hint: string, done: boolean, todo?: boolean, optional?: boolean}[]}
   */
  function setupSteps(me) {
    const db = me.databases;
    // Any agent's sign-in does as well: a person who only uses Codex, or Grok Build or OpenCode on their own sign-in
    // (shared/agents.cjs), has no Claude plan to save.
    const tokenSet = anySignIn(me);
    const dbHint = {
      ready: 'Ready', working: 'Copying the template: about a minute', failed: 'The copy failed: try again on My settings',
      none: 'Not started: start them on My settings',
    };
    // Before the token there is nothing to show: the copy starts when it is saved. After it, a copy that never started is
    // something to do, so it is listed.
    const showDb = db?.available && dbHint[db.status] && (db.status !== 'none' || tokenSet);
    return [
      // A console that started with no repo: sessions have nothing to work on until an admin adds one.
      ...(me.repoNeeded ? [{ key: 'repo', label: 'Add a repo', hint: 'Sessions work on a repo an admin adds in Settings', done: false }] : []),
      ...(me.githubSetupNeeded ? [{ key: 'github', label: 'Connect a GitHub App', hint: 'Sessions push, open pull requests and sign people in through it', done: false }] : []),
      // On one person's own machine sessions push as them, with their gh token: the App is offered, never required.
      ...(me.githubSetupOptional ? [{ key: 'github', label: 'Connect a GitHub App (optional)', hint: 'Sessions push as you with your gh sign-in. An App pushes as a bot, scoped to the repo, and lets teammates sign in', done: false, optional: true }] : []),
      // Right after the App: GitHub never lets an App approve its own pull requests, so review sessions approve through a
      // second one. Offered, never required: sessions work without it, only their approvals do not count.
      ...(me.reviewerSetupNeeded ? [{ key: 'reviewer', label: 'Add the reviewer App (optional)', hint: 'Review sessions approve pull requests through it, since GitHub never lets an App approve its own', done: false, optional: true }] : []),
      { key: 'token', label: 'Choose your agent', hint: 'Pick the AI you already pay for: Claude, Codex (ChatGPT), Grok Build, OpenCode or Antigravity (Google). Any one is enough, and My settings walks you through it', done: tokenSet },
      ...(showDb ? [{ key: 'databases', label: 'Your databases', hint: dbHint[db.status], done: db.status === 'ready', todo: db.status === 'failed' || db.status === 'none' }] : []),
    ];
  }

  /** @returns {boolean}  nothing is left: the console has a repo, an agent's sign-in is saved and the databases are ready (or this console has none) */
  function setupDone(me) {
    return !me.repoNeeded && !me.githubSetupNeeded && anySignIn(me) && (!me.databases?.available || me.databases.status === 'ready');
  }

  /**
   * @returns {boolean}  a Claude token, a Codex sign-in, or another agent's own sign-in (`agentAuth`) is saved, or an agent
   *   can run on a team key the console has (`agents`, from /api/my: Codex's OpenAI key, Antigravity's Gemini key)
   */
  function anySignIn(me) {
    return Boolean(me.claudeToken?.set || me.codexAuth?.set || Object.values(me.agentAuth ?? {}).some((a) => a?.set) || Object.values(me.agents ?? {}).some(Boolean));
  }

  /**
   * The optional steps still open once setup is done, which stay on New session above the form instead of in place of it:
   * the reviewer App, offered to admins only (server.mjs, reviewerSetupNeeded), so finishing the rest never hides it.
   * @returns {{key: string, label: string, hint: string, done: boolean, optional: true}[]}
   */
  function stepsAfterSetup(me) {
    return setupSteps(me).filter((step) => step.key === 'reviewer' && !step.done);
  }

  return { setupSteps, setupDone, stepsAfterSetup };
});
