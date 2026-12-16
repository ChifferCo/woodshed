// The GitHub App tokens of each project: the console's own, a coding session's and an ask session's. Each reaches its
// project's repo alone, from the project's installation of the App. The default project's keep the labels they had
// before there were projects, so a console with one project logs what it did.
//
// A console that borrows its GitHub access (githubBroker.mjs) asks the host's broker for the same three, each narrowed
// the same way, and uses none the broker says can do more: over HTTP, or from a token source handed to the console in
// the process (`config.githubBroker.source`).

import { createGitHubBroker, createInProcessBroker } from './githubBroker.mjs';
import { createTokenSource } from './githubApp.mjs';
import { defaultProject, installationIdFor, projectFor } from './projects.mjs';

// Sessions get less than the console: they push, open PRs, read CI's results and re-run its jobs, and never touch workflows.
// An owner's token scoped to another project's repo (githubUser.mjs) gets the same.
export const SESSION_PERMISSIONS = {
  contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read', checks: 'read', actions: 'write', statuses: 'read',
};
// What a coding session's token may do beyond those, each only where its project file asks for it:
// - `githubWorkflows: write` adds workflows, to change `.github/workflows/`, which GitHub refuses to push without it. A
//   workflow can read the repo's secrets, so it is the project's choice, never the default.
// - `githubProjects: write` adds organization_projects, to put issues on the owner's project boards and set their fields.
//   It is an organization permission: GitHub does not scope it to the repo, so it reaches every board of the repo's owner
//   that the App and the token's person can.
export const WIDER_SESSION_PERMISSIONS = Object.freeze({ workflows: { workflows: 'write' }, projects: { organization_projects: 'write' } });

/**
 * @param {{workflows?: boolean, projects?: boolean}} [wants]
 * @returns {object}  the session permissions, with what each wider setting the session's project asked for adds
 */
export function sessionPermissions(wants = {}) {
  let permissions = { ...SESSION_PERMISSIONS };
  for (const [kind, adds] of Object.entries(WIDER_SESSION_PERMISSIONS)) if (wants[kind]) permissions = { ...permissions, ...adds };
  return permissions;
}

// The wider settings asked for, in a fixed order: `workflows+projects`, the key and label of a token source.
const widerKinds = (wants) => Object.keys(WIDER_SESSION_PERMISSIONS).filter((kind) => wants?.[kind]);
// An ask session (asks.mjs) reads the code, its history and its pull requests, and writes nothing.
const ASK_PERMISSIONS = { contents: 'read', pull_requests: 'read', issues: 'read', metadata: 'read' };

function sourcesFor({ config, privateKey, fetchImpl, now, project, broker }) {
  const suffix = project.default ? '' : `:${project.name}`;
  if (broker) {
    return {
      console: broker.tokenSource({ repo: project.repo, label: `console${suffix}` }),
      sessions: broker.tokenSource({ repo: project.repo, permissions: SESSION_PERMISSIONS, label: `sessions${suffix}` }),
      // A broker may answer with less than asked; a token without what was added here is a narrower one under another name.
      widerSource: (kinds) => broker.tokenSource({
        repo: project.repo, permissions: sessionPermissions(Object.fromEntries(kinds.map((k) => [k, true]))), label: `sessions+${kinds.join('+')}${suffix}`,
        required: kinds.flatMap((k) => Object.keys(WIDER_SESSION_PERMISSIONS[k])),
      }),
      asks: broker.tokenSource({ repo: project.repo, permissions: ASK_PERMISSIONS, label: `asks${suffix}` }),
    };
  }
  const app = { appId: config.githubApp.appId, installationId: installationIdFor(config, project), repo: project.repo, privateKey, fetchImpl, now };
  return {
    console: createTokenSource({ ...app, label: `console${suffix}` }),
    sessions: createTokenSource({ ...app, permissions: SESSION_PERMISSIONS, label: `sessions${suffix}` }),
    widerSource: (kinds) => createTokenSource({ ...app, permissions: sessionPermissions(Object.fromEntries(kinds.map((k) => [k, true]))), label: `sessions+${kinds.join('+')}${suffix}` }),
    asks: createTokenSource({ ...app, permissions: ASK_PERMISSIONS, label: `asks${suffix}` }),
  };
}

/**
 * @param {{config: object, privateKey: string|(() => string|null), fetchImpl?: typeof fetch, now?: () => number}} opts
 * @returns {null|{console: object, sessions: object, asks: object,
 *   forSession: (session: object) => {project: string, default: boolean, repo: string, permissions: object,
 *     widerPermissions: (wants: {workflows?: boolean, projects?: boolean}) => object,
 *     widerSessions: (wants: {workflows?: boolean, projects?: boolean}) => object, console: object, sessions: object, asks: object}}}
 *   the default project's sources, and `forSession` for the project a session runs on (`widerSessions` and
 *   `widerPermissions` for a coding session whose project file says `githubWorkflows: write`, `githubProjects: write` or
 *   both: one source per set asked for, minted and kept apart from the others); null without a GitHub App or
 *   a broker. With a broker, `borrowFor(repo)` asks it for a read-only token to any repo, which is how the Console
 *   settings page checks a repo it is asked to add (addedProjects.mjs) where there is no App to ask.
 */
export function createProjectTokens({ config, privateKey, fetchImpl, now }) {
  if (!config.githubApp && !config.githubBroker) return null;
  // A source in the process when the caller handed one in; otherwise the host's broker, over HTTP.
  const broker = !config.githubBroker ? null
    : config.githubBroker.source ? createInProcessBroker({ source: config.githubBroker.source, now })
      : createGitHubBroker({ ...config.githubBroker, fetchImpl, now });
  // A project an admin removed and added again may be on another installation, so a source is kept per repo and installation.
  const keyOf = (project) => `${project.name}\n${project.repo}\n${broker ? '' : installationIdFor(config, project)}`;
  const byName = new Map();
  const sourcesOf = (project) => {
    const key = keyOf(project);
    if (!byName.has(key)) {
      const { widerSource, ...sources } = sourcesFor({ config, privateKey, fetchImpl, now, project, broker });
      const wider = new Map();
      byName.set(key, {
        ...sources,
        widerSessions(wants) {
          const kinds = widerKinds(wants);
          if (!kinds.length) return sources.sessions;
          const k = kinds.join('+');
          if (!wider.has(k)) wider.set(k, widerSource(kinds));
          return wider.get(k);
        },
      });
    }
    return byName.get(key);
  };
  // The default project's: read each time, since a console that started with no repo gets one when an admin adds it.
  // With none yet there is nothing to mint a token for.
  const ofDefault = (kind) => ({
    token() {
      const main = defaultProject(config);
      if (!main.repo) return Promise.reject(new Error('the console has no repo yet: add one on the Console settings page'));
      return sourcesOf(main)[kind].token();
    },
  });
  return {
    console: ofDefault('console'),
    sessions: ofDefault('sessions'),
    asks: ofDefault('asks'),
    borrowFor: broker ? (repo) => broker.tokenSource({ repo, permissions: { contents: 'read', metadata: 'read' }, label: 'repo check' }).token() : null,
    forSession(session) {
      const project = projectFor(config, session);
      return {
        project: project.name, default: project.name === defaultProject(config).name, repo: project.repo, permissions: SESSION_PERMISSIONS,
        widerPermissions: sessionPermissions, ...sourcesOf(project),
      };
    },
  };
}
