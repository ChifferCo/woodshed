// Sessions a GitHub Actions workflow starts, with no person (docs/reference.md, "A session from a GitHub Actions
// workflow"). The workflow calls the console with its job's OIDC token (actionsOidc.mjs), so no secret is stored:
//
//   POST /api/workflow-runs        {"input": {...}}  ->  202 {id, status, url}
//   POST /api/workflow-runs        {"issue": N}      ->  202 {id, status, url, issue}
//   GET  /api/workflow-runs/<id>   ->  200 {id, status, conclusion, report, costUsd, url}
//
// Only a workflow the repo's project file names under `workflowSessions` may call, from that file on the default branch,
// for an event the entry lists. The session is the workflow's, never the run's actor's: it runs on the team key, one at a
// time and so many a day. A prompt run has a read-only GitHub token and the entry's cost budget (session/workflow.sh).
// With `issues: true` the workflow may name an issue of its repo instead: that starts the issue session the label starts,
// which pushes and opens a pull request.

import { ACTIVE_STATUSES, sessionLink } from './sessions.mjs';

export const WORKFLOW_RUNS_PATH = '/api/workflow-runs';
const RUN_PATH = /^\/api\/workflow-runs\/([0-9a-f]{8})$/;
// The input travels in the session's environment, which ECS caps at 8 KB for everything.
export const MAX_INPUT_CHARS = 2000;
const MAX_BODY_BYTES = 16 * 1024;
export const MAX_WORKFLOW_REPORT_CHARS = 60_000;
const CONCLUSIONS = new Set(['success', 'failure', 'error']);
const DAY_MS = 24 * 3_600_000;
// What is said outside the console of a run whose session never started.
export const FAILED_START = 'The session failed to start. The console shows why.';

const no = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

/** @returns {{conclusion: string, report: string, costUsd: number|null}}  what session/workflow.sh sent to POST /workflow-report */
export function parseWorkflowReport(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('not JSON');
  }
  if (!CONCLUSIONS.has(body?.conclusion)) throw new Error(`conclusion must be one of ${[...CONCLUSIONS].join(', ')}`);
  if (typeof body.report !== 'string') throw new Error('report must be a string');
  const report = body.report.length > MAX_WORKFLOW_REPORT_CHARS ? `${body.report.slice(0, MAX_WORKFLOW_REPORT_CHARS)}\n\n(Cut: the report was longer.)` : body.report;
  return { conclusion: body.conclusion, report, costUsd: Number.isFinite(body.costUsd) ? body.costUsd : null };
}

/** @returns {string}  a workflow file's name without its folder and extension: what a session and its messages call it */
export const workflowName = (file) => file.split('/').pop().replace(/\.ya?ml$/, '');

/**
 * @param {{config: object, store: {state: object, save: () => void}, fleet: object, projects: () => object[],
 *          workflowsOf: (project: object) => Promise<object[]|null>, defaultBranchOf: (project: object) => Promise<string>,
 *          consoleLinksOf: (project: object) => Promise<boolean|null>, verify: (token: string, audience: string) => Promise<object>,
 *          now?: () => number}} deps
 */
export function createWorkflowRuns({ config, store, fleet, projects, workflowsOf, defaultBranchOf, consoleLinksOf, verify, now = Date.now }) {
  // One start at a time for each workflow: two calls at once must not both find it idle.
  const starting = new Set();

  async function urlOf(project, id) {
    const links = await consoleLinksOf(project);
    return links === false || links === null ? null : sessionLink(config.publicUrl, id, config.linkQuery);
  }

  // Who is calling: the project and its workflowSessions entry, or why not.
  async function caller(req) {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return { refusal: no(401, 'send the job\'s OIDC token as a Bearer token') };
    const claims = await verify(token, config.publicUrl);
    const repository = String(claims.repository ?? '');
    const project = projects().find((p) => p.repo && p.repo.toLowerCase() === repository.toLowerCase());
    if (!project) return { refusal: no(403, `${repository} is not one of this console's repos`), claims };
    const entries = await workflowsOf(project);
    if (!entries) return { refusal: no(503, `the console could not read ${project.repo}'s project file: try again`), claims };
    const branch = await defaultBranchOf(project);
    // Both refs: `job_workflow_ref` is the file whose job runs, and `workflow_ref` the one that started the run. Any
    // workflow, one added on a branch too, can call a listed file as a reusable workflow, which the first alone would let in.
    // `owner/name/<file>@refs/heads/<branch>`: GitHub's own names match in any case, the file and the branch exactly.
    const is = (ref, file) => {
      const [owner, name, ...rest] = String(ref ?? '').split('/');
      return `${owner}/${name}`.toLowerCase() === project.repo.toLowerCase() && rest.join('/') === `${file}@refs/heads/${branch}`;
    };
    const entry = entries.find((w) => is(claims.job_workflow_ref, w.workflow) && is(claims.workflow_ref, w.workflow));
    if (!entry) {
      return { refusal: no(403, `${project.repo}'s project file names no workflow session for ${claims.workflow_ref ?? 'this workflow'}: list its file under workflowSessions, and run it from ${branch}`), claims };
    }
    if (!entry.events.includes(claims.event_name)) {
      return { refusal: no(403, `workflowSessions lists ${entry.events.join(', ')} for ${entry.workflow}, not ${claims.event_name}`), claims };
    }
    return { project, entry, claims };
  }

  // The starts of the last 24 hours, kept apart from the sessions, which leave the list.
  function recentRuns() {
    const since = now() - DAY_MS;
    return (store.state.workflowRuns ?? []).filter((r) => Date.parse(r.at) > since);
  }

  // A prompt run keeps its workflow's file in `workflow`, an issue session in `workflowIssue`.
  const sameRun = (session, project, entry) => (session.workflow ?? session.workflowIssue)?.file === entry.workflow
    && String(session.repo).toLowerCase() === project.repo.toLowerCase();

  // A prompt run is over once it reported; an issue session once it stopped, even when a person resumes it later, or once
  // a person has it (took it, was given it, or commented on it while nobody had).
  const isGoing = (session) => ACTIVE_STATUSES.has(session.status) && session.status !== 'stopping'
    && !session.workflow?.reported && !session.workflowIssue?.over && !(session.workflowIssue && session.assignee);

  async function start({ project, entry, claims }, { issue, input }) {
    const key = `${project.name}\n${entry.workflow}`;
    if (starting.has(key)) return no(409, 'a run of this workflow is being started already');
    starting.add(key);
    try {
      const runs = recentRuns();
      // A token starts one run: a copy of it, out of a log say, starts nothing more.
      if (claims.jti && runs.some((r) => r.jti === claims.jti)) return no(401, 'this token already started a run: ask for a new one');
      if (runs.filter((r) => r.project === project.name && r.workflow === entry.workflow).length >= entry.perDay) {
        return no(429, `${entry.workflow} has started its ${entry.perDay} runs of the last 24 hours (workflowSessions perDay)`);
      }
      if (issue !== null && !entry.issues) return no(403, `workflowSessions does not let ${entry.workflow} start issue sessions (issues: true)`);
      if (issue === null && !entry.prompt) return no(403, `workflowSessions names no prompt for ${entry.workflow}: it starts issue sessions only, with {"issue": N}`);
      // Every refusal of the issue comes before the running session is stopped for a new one.
      const target = issue === null ? null : await fleet.issueForWorkflow({ project, number: issue });
      const busy = fleet.sessions().filter((s) => sameRun(s, project, entry) && isGoing(s));
      if (busy.length && entry.whenRunning !== 'replace') {
        return no(409, 'a run of this workflow is still going (workflowSessions whenRunning: refuse)', { id: busy[0].id });
      }
      for (const session of busy) {
        // A running issue session holds work of its own: it is stopped only once that is pushed.
        const requireCheckpoint = Boolean(session.workflowIssue) && session.status === 'running';
        try {
          await fleet.stop(session, 'Replaced by a newer run of its workflow', { requireCheckpoint });
        } catch (err) {
          if (!requireCheckpoint || !err.shown) throw err;
          // The push's own error stays in the console's log: a job's output may be public.
          return no(409, 'the running session\'s work could not be pushed, so it keeps running and nothing new started', { id: session.id });
        }
      }
      const name = workflowName(entry.workflow);
      const repoUrl = `https://github.com/${project.repo}`;
      const runUrl = /^\d+$/.test(String(claims.run_id)) ? `${repoUrl}/actions/runs/${claims.run_id}` : repoUrl;
      const startedBy = `workflow:${name}`;
      const session = target
        ? await fleet.startIssueForWorkflow({ project, number: issue, ...target, startedBy, workflowIssue: { file: entry.workflow, event: claims.event_name, runUrl } })
        : await fleet.createSession({
          kind: 'task', number: null, title: `Workflow: ${name}`, startedBy, trigger: 'workflow', project, background: true,
          workflow: { file: entry.workflow, prompt: entry.prompt, maxUsd: entry.maxUsd, input, event: claims.event_name, ...(entry.slack ? { slack: entry.slack } : {}), runUrl },
        });
      store.state.workflowRuns = [...recentRuns(), { project: project.name, workflow: entry.workflow, at: new Date(now()).toISOString(), jti: claims.jti ?? null, id: session.id }];
      store.save();
      console.log('workflowRuns: run started', { id: session.id, repo: project.repo, workflow: entry.workflow, ...(issue === null ? {} : { issue }), event: claims.event_name, actor: claims.actor ?? null, run: claims.run_id ?? null });
      return { status: 202, body: { id: session.id, status: session.status, url: await urlOf(project, session.id), ...(issue === null ? {} : { issue }) } };
    } finally {
      starting.delete(key);
    }
  }

  async function result({ project, entry }, id) {
    const session = fleet.find(id);
    // Another workflow's run reads as none at all.
    if (!session || !sameRun(session, project, entry)) return no(404, 'no such run of this workflow');
    const url = await urlOf(project, id);
    // An issue session has no report: its pull request is its result.
    if (session.workflowIssue) return { status: 200, body: { id, status: session.status, conclusion: null, report: null, costUsd: null, url, issue: session.number } };
    const { reported, conclusion, report, costUsd } = session.workflow;
    if (reported) return { status: 200, body: { id, status: 'done', conclusion, report, costUsd, url } };
    if (ACTIVE_STATUSES.has(session.status)) return { status: 200, body: { id, status: session.status, conclusion: null, report: null, costUsd: null, url } };
    // A failed start's error is the launcher's own words, which can name the installation's account: the workflow's job
    // summary may be public, so the console alone shows it.
    const why = session.status === 'failed' ? FAILED_START
      : `The run ended without a report: ${String(session.stopReason ?? 'it stopped').split('\n')[0]}`;
    return { status: 200, body: { id, status: 'done', conclusion: 'error', report: why, costUsd: null, url } };
  }

  async function readRequest(req) {
    let text = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      text += chunk;
      if (text.length > MAX_BODY_BYTES) throw Object.assign(new Error('too large'), { shown: true, status: 413 });
    }
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw Object.assign(new Error('the body is not JSON'), { shown: true, status: 400 });
    }
    const issue = body?.issue ?? null;
    if (issue !== null) {
      if (!Number.isSafeInteger(issue) || issue < 1) throw Object.assign(new Error('issue must be the number of an issue of this repo'), { shown: true, status: 400 });
      if (body.input !== undefined) throw Object.assign(new Error('send issue or input, not both: an issue session reads its issue'), { shown: true, status: 400 });
    }
    const input = body?.input ?? {};
    if (typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('input must be a JSON object'), { shown: true, status: 400 });
    const json = JSON.stringify(input);
    if (json.length > MAX_INPUT_CHARS) throw Object.assign(new Error(`input is at most ${MAX_INPUT_CHARS} characters of JSON`), { shown: true, status: 400 });
    return { issue, input: json };
  }

  async function answer(req, pathname) {
    const run = RUN_PATH.exec(pathname);
    const starts = pathname === WORKFLOW_RUNS_PATH && req.method === 'POST';
    if (!starts && !(run && req.method === 'GET')) return no(404, 'not found');
    const who = await caller(req);
    if (who.refusal) {
      console.warn('workflowRuns: refused', { why: who.refusal.body.error, repository: who.claims?.repository ?? null, workflowRef: who.claims?.workflow_ref ?? null, event: who.claims?.event_name ?? null });
      return who.refusal;
    }
    if (!starts) return result(who, run[1]);
    const out = await start(who, await readRequest(req));
    if (out.status !== 202) console.warn('workflowRuns: refused', { why: out.body.error, repository: who.project.repo, workflow: who.entry.workflow });
    return out;
  }

  return {
    isPath: (pathname) => pathname === WORKFLOW_RUNS_PATH || pathname.startsWith(`${WORKFLOW_RUNS_PATH}/`),
    async handle(req, res, pathname) {
      let out;
      try {
        out = await answer(req, pathname);
      } catch (err) {
        // fleet.createSession's refusals (a project not ready) are shown; anything else is the console's own failure.
        if (!err.shown) console.error('workflowRuns: call failed', { message: String(err?.message ?? err).split('\n')[0] });
        else console.warn('workflowRuns: refused', { why: err.message });
        out = no(err.shown ? err.status ?? 409 : 500, err.shown ? err.message : 'the console could not answer: try again');
      }
      // A body left unread would hold the connection.
      req.resume();
      res.writeHead(out.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(out.body));
    },
  };
}
