// New session's choices: which agents it offers and picks first, their permission modes and what each does, Claude Code's
// models, what "default" is for a person, which project it opens on, and when a start waits or is refused for room.
// Plain functions over the answers of GET /api/my and GET /api/my/projects, with no page around them, so every client
// that starts a session offers the same.
//
// One file for the page (a script that sets `WoodshedNewSession`, which launcher.js draws) and for anything that
// imports it (required), as openPulls.cjs is.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../../shared/agents.cjs'));
  else root.WoodshedNewSession = factory(root.WoodshedAgents);
})(typeof globalThis === 'undefined' ? this : globalThis, function (agents) {
  'use strict';

  // The values the console accepts (MODELS in sessions.mjs), first the default.
  const CLAUDE_MODELS = [
    { value: '', label: 'default', words: 'Claude’s own default' }, { value: 'opus', label: 'opus', words: 'Most capable' },
    { value: 'sonnet', label: 'sonnet', words: 'Balanced, faster' }, { value: 'haiku', label: 'haiku', words: 'Smallest and quickest' },
    { value: 'fable', label: 'fable', words: 'Newest generation' },
  ];

  // What each permission mode does (PERMISSION_MODES and CODEX_PERMISSION_MODES in sessions.mjs), first the default.
  const MODES = {
    claude: [['auto', 'Works unattended; refuses what looks risky'], ['acceptEdits', 'Edits freely, asks before commands'],
      ['plan', 'Plans only, changes nothing'], ['default', 'Asks before every tool']],
    codex: [['auto', 'Works unattended; asks when the model decides to'], ['plan', 'Read-only, changes nothing'],
      ['default', 'Codex\u2019s own approval policy']],
  };
  // The same in an agent that is not Claude Code or Codex (the entrypoint's mapping onto its flags).
  const OWN_MODE_WORDS = {
    auto: 'Works unattended, without asking', acceptEdits: 'Edits freely, asks before commands', plan: 'Plans only, changes nothing',
    default: 'The agent\u2019s own approval rules',
  };

  /** @returns {{value: string, label: string, words: string}[]}  Claude Code's models, the default first */
  function claudeModels() {
    return CLAUDE_MODELS;
  }

  /** @returns {{value: string, words: string}[]}  an agent's permission modes and what each does, the default first */
  function modesOf(id) {
    if (Object.hasOwn(MODES, id)) return MODES[id].map(([value, words]) => ({ value, words }));
    const { permissionModes, modeWords } = agents.agent(id);
    return permissionModes.map((value) => ({ value, words: modeWords?.[value] ?? OWN_MODE_WORDS[value] }));
  }

  /**
   * The agents set up to run (`agents` in /api/my): a Claude token, a Codex sign-in or the team's OpenAI key, or the
   * person's own sign-in for the others. A console from before `agents` offers Claude and Codex, and one from before the
   * other agents never lists them, which leaves them out. With none, the first agent alone.
   * @param {object|null} me  GET /api/my
   * @returns {string[]}  never empty
   */
  function offeredAgents(me) {
    const offered = agents.AGENT_IDS.filter((id) => (me?.agents ? me.agents[id] : ['claude', 'codex'].includes(id)));
    return offered.length ? offered : agents.AGENT_IDS.slice(0, 1);
  }

  /** @returns {string}  the agent picked until the person picks one: Codex for someone with only a Codex sign-in saved, else the first offered */
  function defaultAgent(me) {
    const offered = offeredAgents(me);
    return !me?.claudeToken?.set && me?.codexAuth?.set && offered.includes('codex') ? 'codex' : offered[0];
  }

  /**
   * The project New session opens on: the person's default while it can start sessions, else the first that can.
   * @param {{projects?: {name: string}[], defaultProject?: string}|null} view  GET /api/my/projects
   * @param {Object<string, object>} [blockers]  `projectBlockers` in /api/my, by project name (databaseGate.mjs)
   * @returns {string}  its name, '' with no project
   */
  function openingProject(view, blockers = {}) {
    const projects = view?.projects ?? [];
    const preferred = projects.find((p) => p.name === view.defaultProject) ?? projects[0];
    if (!preferred || !blockers[preferred.name]) return preferred?.name ?? '';
    return (projects.find((p) => !blockers[p.name]) ?? preferred).name;
  }

  const SAVED_IN = { claude: '~/.claude/settings.json (what /model writes)', codex: '~/.codex/config.toml (what /model writes)' };

  /**
   * What an agent's default model is, for its menu (`label`), its card (`meta`) and a tooltip (`title`).
   * @param {string} id  the agent
   * @param {object|null} [defaults]  `agentDefaults` in /api/my (savedChoices in claudeSettings.mjs)
   * @returns {{label: string, meta: string, title: string}}
   */
  function defaultModel(id, defaults = null) {
    const d = defaults?.[id];
    if (d?.read && d.model) {
      return { label: `${d.model} (your last pick)`, meta: `${d.model} (saved)`,
        title: `Saved in your ${SAVED_IN[id]}, which your sessions share: a new session starts on it` };
    }
    // Claude Code picks Opus or Sonnet by the plan (and Anthropic's own switches), which the console cannot see.
    if (id === 'claude' && d?.read) {
      return { label: 'plan default (Opus or Sonnet)', meta: 'plan default',
        title: 'Nothing saved by /model yet: Claude Code picks Opus or Sonnet by your plan' };
    }
    // The card's title names the agent already, so its line says only `default`.
    return { label: 'default', meta: 'default', title: `${agents.agent(id).product}\u2019s own default: the console cannot tell which model it picks` };
  }

  /** @returns {object|null}  `paused` in /api/my while the person is at the cap on paused sessions, where a start is refused until one is removed */
  function pausedCap(me) {
    const paused = me?.paused;
    return paused && paused.limit != null && paused.count >= paused.limit && paused.sessions?.length ? paused : null;
  }

  /** @returns {boolean}  a session started now waits in line for one to stop; a limit of null is none, and the line never fills */
  function linesUp(me) {
    return Boolean(me && me.limit != null && me.running >= me.limit);
  }

  return { claudeModels, modesOf, offeredAgents, defaultAgent, openingProject, defaultModel, pausedCap, linesUp, SAVED_IN };
});
