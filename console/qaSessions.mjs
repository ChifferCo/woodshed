// QA in a Woodshed session, for a project whose file says `pullRequests.qa.runner: woodshed`: the QA label on a pull
// request starts a session on its branch (fleet.handleQaLabel), which runs session/qa.sh with the same prompts and
// verdict as the QA actions (shared/qa/qa.mjs), then sends its report to POST /qa-report (sessionApi.mjs). The console
// writes the report into the pull request's QA comment and stops the session (fleet.qaFinished). Before the report,
// the session sends the browser's video of each page the tests opened (POST /qa-video) and a still from the first
// (POST /qa-poster), and each test case's screenshot (POST /qa-screenshot), which the console keeps for
// QA_RECORDING_DAYS where its provider keeps files, never in the repo (qaRecordings.mjs), for the comment to show and link.

import { QA_RECORDING_DAYS } from './qaRecordings.mjs';

// GitHub caps a comment at 65536 characters; the report is cut to leave room for the heading and the footer.
export const MAX_REPORT_CHARS = 60_000;
// The run log a QA session sends (POST /qa-log): its steps and how each claude pass ended, a few KB in practice.
export const MAX_QA_LOG_BYTES = 100 * 1024;
const CONCLUSIONS = new Set(['success', 'failure', 'neutral']);
// A QA run's videos: the browser's recording of each page the tests opened, as Playwright writes them (WebM), about
// 2 MB a minute at 1280x720. The console holds one whole in memory on its way to the store (its container has 512 MB),
// so the cap is kept to a quarter-hour page, and a session sends one at a time.
export const MAX_QA_VIDEO_BYTES = 25 * 1024 * 1024;
export const MAX_QA_VIDEOS = 5;
// A QA run's screenshots: each browser test case's last one and the one at its failure, as test.txt has the tests save
// them (`.qa/screenshots/TC-N-final.png`, `TC-N-FAILED.png`), PNG viewport captures of some hundred KB. Capped so a big
// plan neither floods the comment nor the store.
export const MAX_QA_SCREENSHOTS = 16;
export const MAX_QA_SCREENSHOT_BYTES = 2 * 1024 * 1024;
// A screenshot's name, its file's without `.png`: the test case it belongs to, and which of its two.
export const QA_SCREENSHOT_NAME_RE = /^(TC|EC)-([1-9][0-9]{0,2})-(final|FAILED)$/;
// GitHub refuses a comment past 65536 characters: screenshots that would pass this are left out of it.
const MAX_COMMENT_CHARS = 65_000;
const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
// The spinner Claude's GitHub Action shows while it works, so a running review or QA looks the same as one in Actions.
export const SPINNER_HTML = '<img src="https://github.com/user-attachments/assets/5ac382c7-e004-429b-8e35-7feb3e8f9c6f" width="14px" height="14px" style="vertical-align: middle; margin-left: 4px;" />';

/**
 * @param {{heading: string, sessionUrl: string|null}} args
 * @returns {string}  the QA comment while the session runs
 */
export function runningComment({ heading, sessionUrl }) {
  const where = sessionUrl ? `[a Woodshed session](${sessionUrl})` : 'a Woodshed session';
  return `${heading}\n\n**Running** in ${where}: planning the tests, then running them in a browser, which it records. ${SPINNER_HTML}\n`;
}

/**
 * The QA comment for a run that did not start because it had no Claude to run on: the reason, which names the
 * starter's own settings, stays on the console, where `hint` points.
 * @param {{heading: string, hint: string}} args
 * @returns {string}
 */
export function qaNotStartedComment({ heading, hint }) {
  return `${heading}\n\n**Did not start**: it has no Claude to run on. ${hint}\n`;
}

/** @returns {boolean}  whether the bytes are a WebM file, the only kind of video the session sends */
export function isWebm(buffer) {
  return buffer.length > WEBM_MAGIC.length && buffer.subarray(0, WEBM_MAGIC.length).equals(WEBM_MAGIC);
}

/**
 * @param {{url: string, bytes: number}[]} videos  each on the console, behind its sign-in unless `open`
 * @param {string|null} poster  a still from the first, at a public address, shown linking to it
 * @param {boolean} [open]  the videos open with no sign-in (`pullRequests.qa.recordings: public`)
 * @returns {string}  the comment's lines for the recordings, empty with none
 */
export function videoLine(videos = [], poster = null, open = false) {
  if (!videos.length) return '';
  const size = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const links = videos.length === 1
    ? `[watch](${videos[0].url}) (${size(videos[0].bytes)})`
    : videos.map((v, i) => `[page ${i + 1}](${v.url}) (${size(v.bytes)})`).join(' · ');
  const what = videos.length === 1 ? 'the browser during the tests' : 'the browser during the tests, a video for each page it opened';
  const line = `🎥 **Recording** of ${what}, on the console for ${QA_RECORDING_DAYS} days${open ? '' : ' (sign in to watch)'}: ${links}`;
  // GitHub plays no video an app links, so the comment shows a still that opens the first.
  return poster ? `[![The QA run's recording](${poster})](${videos[0].url})\n\n${line}` : line;
}

/**
 * The QA comment once the run is over, as the QA actions write it: the verdict's line, then the report when it has
 * test cases, with each test case's screenshots under it, and a link to the browser's recording when the session sent one.
 * @param {{heading: string, verdict: {status: string, total: number}, report: string, sessionUrl: string|null,
 *   videos?: {url: string, bytes: number}[], poster?: string|null, open?: boolean,
 *   screenshots?: {name: string, url: string}[]}} args  `screenshots` as withScreenshots shows them
 * @returns {string}
 */
export function finishedComment({ heading, verdict, report, sessionUrl, videos = [], poster = null, open = false, screenshots = [] }) {
  const video = videos.length ? `${videoLine(videos, poster, open)}\n\n` : '';
  const footer = sessionUrl ? `---\n\nRun in [a Woodshed session](${sessionUrl}), whose terminal shows the run.\n` : '';
  const shown = verdict.total > 0 && report.trim() ? report.trim() : '';
  const comment = (shots) => {
    const body = withScreenshots(shown, shots);
    return `${heading}\n\n${verdict.status}\n\n${video}${body ? `${body}\n\n` : ''}${footer}`;
  };
  // A report near the cap keeps its text: the last screenshots go first.
  let shots = inReportOrder(screenshots.filter((s) => QA_SCREENSHOT_NAME_RE.test(s?.name ?? '') && typeof s.url === 'string'));
  while (shots.length && comment(shots).length > MAX_COMMENT_CHARS) shots = shots.slice(0, -1);
  return comment(shots);
}

/**
 * The report with each test case's screenshots at the end of its own section (`## TC-N:` or `## EC-N:`), the failure's
 * first. The model writes no image (test.txt): these are the console's, so the headings the brief reads stay as they were
 * (decisionBrief.qaReportFrom). Screenshots of a case the report has no section for follow it, under their own fold.
 * @param {string} report
 * @param {{name: string, url: string}[]} screenshots  each at a public address, GitHub's image proxy fetching it
 * @returns {string}
 */
export function withScreenshots(report, screenshots = []) {
  if (!screenshots.length) return report;
  const byCase = new Map();
  for (const s of inReportOrder(screenshots)) {
    const key = s.name.replace(/-(final|FAILED)$/, '');
    byCase.set(key, [...(byCase.get(key) ?? []), s]);
  }
  const lines = report ? report.split('\n') : [];
  const out = [];
  let open = null;
  const close = () => {
    if (!open || !byCase.has(open)) return;
    while (out.length && out.at(-1).trim() === '') out.pop();
    out.push('', screenshotLine(byCase.get(open)), '');
    byCase.delete(open);
  };
  for (const line of lines) {
    if (line.startsWith('## ')) {
      close();
      open = /^## ((?:TC|EC)-[1-9][0-9]*):/.exec(line)?.[1] ?? null;
    }
    out.push(line);
  }
  close();
  const left = [...byCase.values()].flat();
  if (left.length) {
    while (out.length && out.at(-1).trim() === '') out.pop();
    out.push(...(out.length ? [''] : []), '<details><summary>📸 Screenshots</summary>', '', screenshotLine(left, true), '', '</details>');
  }
  return out.join('\n');
}

// Test cases, then edge cases, each by number, a failure's before its last: the order the report has them in.
function inReportOrder(screenshots) {
  const rank = (s) => {
    const [, kind, n, which] = QA_SCREENSHOT_NAME_RE.exec(s.name);
    return (kind === 'TC' ? 0 : 10_000) + Number(n) * 2 + (which === 'FAILED' ? 0 : 1);
  };
  return [...screenshots].sort((a, b) => rank(a) - rank(b));
}

// Small, side by side, each opening the full size.
function screenshotLine(shots, named = false) {
  return shots.map((s) => {
    const [, kind, n, which] = QA_SCREENSHOT_NAME_RE.exec(s.name);
    const alt = `${kind}-${n} ${which === 'FAILED' ? 'at the failure' : 'at the end'}`;
    const img = `<a href="${s.url}"><img src="${s.url}" width="420" alt="${alt}"></a>`;
    return named ? `${alt}: ${img}` : img;
  }).join(' ');
}

/**
 * @param {string} raw  the body session/qa.sh posts
 * @returns {{verdict: {conclusion: string, title: string, status: string, total: number}, report: string,
 *   sha: string, costUsd: number|null}}
 * @throws {Error}  saying what is wrong, for the 400 the session logs
 */
export function parseQaReport(raw) {
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error('body must be JSON');
  }
  const v = body?.verdict;
  if (!CONCLUSIONS.has(v?.conclusion)) throw new Error('verdict.conclusion must be success, failure or neutral');
  if (typeof v.title !== 'string' || typeof v.status !== 'string' || !Number.isInteger(v.total)) {
    throw new Error('verdict must have a title, a status and a total');
  }
  if (typeof body.sha !== 'string' || !/^[0-9a-f]{40}$/.test(body.sha)) throw new Error('sha must be a commit');
  const report = typeof body.report === 'string' ? body.report.slice(0, MAX_REPORT_CHARS) : '';
  const costUsd = Number.isFinite(body.costUsd) ? body.costUsd : null;
  return {
    verdict: { conclusion: v.conclusion, title: v.title.slice(0, 200), status: v.status.slice(0, 500), total: v.total },
    report, sha: body.sha, costUsd,
  };
}
