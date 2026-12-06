// The merge risk and QA a pull request carries, read back from GitHub for the AI reviews tab: the `Merge risk` check
// the review posts on the commit it reviewed (console/fleet.mjs, submitReview; the Actions review's the same), with its
// `merge risk: <tier>` label, and the QA check a QA run posts (fleet.mjs qaFinished, .github/actions/qa/report). Their
// names are the project file's `pullRequests.mergeRisk.check` and `pullRequests.qa.check` on the default branch, as the
// console reads them; `Merge risk` and `QA` when it names none.
//
// Nothing here is new data, and nothing is a gate: the page shows what GitHub has, and the decision brief stays the
// console's. Pure: GraphQL nodes in, plain objects out.

import { parseProject } from '../project.mjs';
import { parseYaml } from '../yamlLite.mjs';

export const DEFAULT_NAMES = Object.freeze({ mergeRisk: 'Merge risk', qa: 'QA' });
const TIERS = ['Low', 'Medium', 'High'];
const TIER_RE = /^(Low|Medium|High)\b[ \t]*:?[ \t]*/i;
const LABEL_RE = /^merge risk:[ \t]*(low|medium|high)$/i;

/**
 * The check names a project file's text gives, and whether it asks for each at all. A file that does not read, or none,
 * gives the defaults with neither asked for: the page then shows a check only when GitHub has one.
 *
 * @param {string|null} text  `.woodshed/project.yaml` on the default branch
 * @returns {{mergeRisk: string, qa: string, asks: {mergeRisk: boolean, qa: boolean}}}
 */
export function checkNamesOf(text) {
  let gates = null;
  try {
    gates = text ? parseProject(parseYaml(text)).pullRequests : null;
  } catch {
    gates = null;
  }
  return {
    mergeRisk: gates?.mergeRisk?.check || DEFAULT_NAMES.mergeRisk,
    qa: gates?.qa?.check || DEFAULT_NAMES.qa,
    asks: { mergeRisk: Boolean(gates?.mergeRisk), qa: Boolean(gates?.qa) },
  };
}

/** The check runs on a commit, flat: fetchPrChecks's `checkSuites { risk, qa }`, each a `checkRuns` read by name. */
export function checkRunsOf(commit) {
  const runs = [];
  for (const suite of commit?.checkSuites?.nodes || []) {
    for (const key of ['risk', 'qa', 'checkRuns']) {
      for (const run of suite?.[key]?.nodes || []) if (run?.name) runs.push(run);
    }
  }
  return runs;
}

// The newest run of that name: a later run (a QA run again, a review of a pushed commit) replaces the one before. By
// GitHub's id, which a run has from the moment it is queued, where its times come only once it starts and ends.
function newest(runs, name) {
  const named = runs.filter((r) => r.name === name);
  named.sort((a, b) => (Number(b.databaseId) || 0) - (Number(a.databaseId) || 0)
    || String(b.completedAt || b.startedAt || '').localeCompare(String(a.completedAt || a.startedAt || '')));
  return named[0] || null;
}

function shape(run, headSha) {
  return {
    name: run.name,
    status: String(run.status || '').toLowerCase() || null,
    conclusion: run.conclusion ? String(run.conclusion).toLowerCase() : null,
    title: String(run.title || '').trim(),
    summary: String(run.summary || '').trim(),
    url: run.permalink || run.detailsUrl || null,
    at: run.completedAt || run.startedAt || null,
    commit: headSha,
    current: true,
  };
}

/**
 * The merge risk and QA on the pull request's head commit, for the AI reviews tab. Merge risk is the check's tier and
 * reason (its title, `High: touches the billing path`), else the `merge risk: <tier>` label, which stays on the pull
 * request after a push the review has not read yet, so it is said to be of an older commit. Null for one neither found
 * nor asked for by the project file; `{missing: true}` for one asked for and not found on the head commit, unless the
 * read was `partial` (past one page of check suites), where not found is not the same as not there.
 *
 * @param {{runs: object[], labels: string[], headSha: string|null, names: ReturnType<typeof checkNamesOf>, partial?: boolean}} read
 */
export function prChecksOf({ runs = [], labels = [], headSha = null, names = checkNamesOf(null), partial = false }) {
  let mergeRisk = null;
  const risk = newest(runs, names.mergeRisk);
  if (risk) {
    const c = shape(risk, headSha);
    const m = TIER_RE.exec(c.title);
    const tier = m ? TIERS.find((t) => t.toLowerCase() === m[1].toLowerCase()) : null;
    mergeRisk = { ...c, tier, reason: m ? c.title.slice(m[0].length).trim() : c.title, fromLabel: false };
  } else {
    const label = labels.map((l) => LABEL_RE.exec(String(l).trim())).find(Boolean);
    if (label) {
      const tier = TIERS.find((t) => t.toLowerCase() === label[1].toLowerCase());
      mergeRisk = {
        name: names.mergeRisk, status: 'completed', conclusion: null, title: '', summary: '', url: null, at: null,
        commit: null, current: false, tier, reason: '', fromLabel: true,
      };
    } else if (names.asks.mergeRisk && !partial) {
      mergeRisk = { name: names.mergeRisk, missing: true };
    }
  }
  let qa = null;
  const q = newest(runs, names.qa);
  if (q) qa = shape(q, headSha);
  else if (names.asks.qa && !partial) qa = { name: names.qa, missing: true };
  return { mergeRisk, qa };
}

/**
 * The QA recordings a check's summary links, for the AI reviews tab to play. Only the console's own recording paths on
 * `origin` count (the page's own origin): a link to any other host is never loaded, since a video that preloads tells
 * its host who opened the tab. The line is taken out of the summary only when it gave at least one recording.
 * Inlined into the review page (page.mjs), so it must stay self-contained.
 *
 * @param {string} summary
 * @param {string} origin  `location.origin`
 * @returns {{summary: string, recordings: {label: string, url: string}[]}}
 */
export function recordingsOf(summary, origin) {
  const recordings = [];
  const link = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  const path = /^\/(?:qa\/[0-9a-f]{8}\/video\/[1-9][0-9]?|qa-video\/[0-9a-f]{8}\/[0-9a-f]{32}\/[1-9][0-9]?\.webm)$/;
  const rest = String(summary || '').replace(/^.*\*\*Recording\*\*.*$/gm, (line) => {
    const found = [];
    let m;
    link.lastIndex = 0;
    while ((m = link.exec(line))) {
      let u = null;
      try { u = new URL(m[2]); } catch { u = null; }
      if (u && u.origin === origin && path.test(u.pathname) && !u.search && !u.hash) found.push({ label: m[1], url: u.href });
    }
    if (!found.length) return line;
    for (const f of found) recordings.push(f);
    return '';
  }).trim();
  return { summary: rest, recordings };
}
