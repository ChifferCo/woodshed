// Posts each pull request a session opens to Slack, with its decision brief in the post's thread, as the bot whose token is the console's
// slack-bot-token secret. Console only, like the GitHub App key: a session never sees the token. The channel is a
// setting on the Console settings page, kept in state.json as `settings.slackChannel`; a project may have its own,
// from its repo's Settings page (Console settings → Repos), under `settings.projectSlackChannels` by project name.

import crypto from 'node:crypto';

export const SLACK_TOKEN_SECRET = 'slack-bot-token';
export const SLACK_SIGNING_SECRET = 'slack-signing-secret';
const POST_TIMEOUT_MS = 10_000;
// A channel's ID, as its About tab shows it: a name would be refused by Slack as channel_not_found.
const CHANNEL_RE = /^[CG][A-Z0-9]{8,}$/;
const MEMBER_RE = /^[UW][A-Z0-9]{6,}$/;

const API = 'https://slack.com/api/';
const READ_METHODS = new Set(['users.info', 'users.lookupByEmail', 'users.list', 'conversations.list', 'conversations.replies', 'chat.getPermalink']);
// Where Slack's interactivity payloads say to answer a shortcut (`response_url`): nowhere else gets a post from here.
const RESPONSE_URL_RE = /^https:\/\/hooks\.slack\.com\/[A-Za-z0-9/_-]{1,300}$/;
// Slack returns at most 1,000 members a call, so this reads two: only the first 2,000 can be found by name. A member
// ID always works. Channels are read the same way, so a workspace past 2,000 channels finds the rest by ID.
const LIST_LIMIT = 1000;
const LIST_PAGES = 2;
const THREAD_PAGES = 5;
// A question's pictures (screenshots, mostly), downloaded by the console for its session (asks.mjs).
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** @typedef {{id: string, name: string, type: string, size: number, url: string}} SlackFile */

// The bot token goes only to Slack's file host, over https.
function filesHost(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'files.slack.com';
  } catch {
    return false;
  }
}

// The body, read no further than `maxBytes`: null past it. The size Slack lists is not trusted to bound the memory.
async function readCapped(res, maxBytes) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const whole = Buffer.from(await res.arrayBuffer());
    return whole.length > maxBytes ? null : whole;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * The pictures of a message's `files`, as `download` takes them: no deleted file, none the workspace's plan hides, none
 * past the size the console fetches.
 * @returns {SlackFile[]}
 */
export function picturesOf(files) {
  if (!Array.isArray(files)) return [];
  return files
    .filter((f) => f && typeof f.id === 'string' && PICTURE_TYPES.has(String(f.mimetype ?? '').toLowerCase()) && !f.mode?.match?.(/tombstone|hidden_by_limit/)
      && filesHost(f.url_private_download ?? f.url_private) && Number(f.size ?? 0) <= MAX_PICTURE_BYTES)
    .map((f) => ({ id: f.id, name: String(f.name || 'picture'), type: String(f.mimetype).toLowerCase(), size: Number(f.size ?? 0), url: f.url_private_download ?? f.url_private }));
}
const THREAD_PAGE_SIZE = 200;
// The channel picker asks on each keystroke (after a pause); Slack allows conversations.list about 20 times a minute,
// so the list is kept this long and searched here, as the member search does with users.list.
const CHANNELS_KEPT_MS = 60_000;
const CHANNEL_MATCHES = 50;
/** The scopes listing channels takes: public ones, and the private ones the bot is in. */
export const CHANNEL_SCOPES = ['channels:read', 'groups:read'];
// Slack's limit for one message's markdown_text is 12,000 characters.
const MARKDOWN_PART_CHARS = 11_000;

/**
 * @param {string} markdown
 * @returns {string[]}  the text in parts Slack takes, cut at a blank line where there is one
 */
export function splitMarkdown(markdown) {
  const parts = [];
  let rest = String(markdown);
  while (rest.length > MARKDOWN_PART_CHARS) {
    const cut = rest.lastIndexOf('\n\n', MARKDOWN_PART_CHARS);
    const at = cut > MARKDOWN_PART_CHARS / 2 ? cut : MARKDOWN_PART_CHARS;
    parts.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Slack reads `<`, `>` and `&` in a message's text as markup. */
function escapeText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const TIER_TAGS = { Low: '🟢 Low risk', Medium: '🟡 Medium risk', High: '🔴 High risk' };

/**
 * @param {{title: string, url: string, tier?: 'Low'|'Medium'|'High'|null}} args  `tier` is the AI review's Merge
 *   risk; without the argument there is no tag, and null says none was posted
 * @returns {string}  `PR title #123 🟢 Low risk`, the number linking to the pull request (Slack's `<url|text>`)
 */
export function prMessage({ title, url, tier }) {
  const tag = tier === undefined ? '' : ` ${TIER_TAGS[tier] ?? '⚪ Risk not posted'}`;
  const number = /\/pull\/(\d+)/.exec(String(url))?.[1];
  const link = number ? `<${escapeText(url)}|#${number}>` : `<${escapeText(url)}>`;
  return `${escapeText(title)} ${link}${tag}`;
}

/**
 * For text quoted into a `markdown_text` message, where an HTML entity may show as typed: angle brackets become
 * look-alikes, so nothing can read as a Slack link or mention and nothing shows as `&lt;`; `](` is split, so no
 * Markdown link can hide where it goes; and a zero-width space after `@` stops `@channel` or `@here` from notifying.
 * @param {string} text
 * @returns {string}
 */
export function plainText(text) {
  return String(text ?? '').replace(/</g, '‹').replace(/>/g, '›').replace(/\]\(/g, '] (').replace(/@/g, '@\u200b');
}

/**
 * @param {{store: {state: object, save: () => void}, secrets: {read: (name: string) => Promise<string|null>}|null,
 *          fetchImpl?: typeof fetch, now?: () => number}} deps  with no channel set, or no secret store, there is nowhere to post
 */
export function createSlack({ store, secrets, fetchImpl = fetch, now = Date.now }) {
  const channel = () => store.state.settings?.slackChannel ?? '';
  const projectChannels = () => store.state.settings?.projectSlackChannels ?? {};

  /**
   * @param {string|null} project  the project's name
   * @returns {{channel: string, from: 'project'|'console'}}  the project's own channel, or else the console's
   */
  function channelFor(project) {
    const own = project ? projectChannels()[project] : '';
    return own ? { channel: own, from: 'project' } : { channel: channel(), from: 'console' };
  }

  /**
   * @param {string} value  an empty channel turns the posts off
   * @returns {string}  the channel as it would be kept
   * @throws {Error}  shown on the page, for anything but a channel ID
   */
  function checkChannel(value) {
    const next = String(value ?? '').trim();
    if (next && !CHANNEL_RE.test(next)) {
      throw Object.assign(new Error('give the channel\'s ID, such as C0123456789: it is at the bottom of the channel\'s About tab'), { shown: true });
    }
    return next;
  }

  /** @param {{channel: string, by: string}} args */
  function setChannel({ channel: value, by }) {
    const next = checkChannel(value);
    const before = channel();
    if (next === before) return;
    store.state.settings = { ...store.state.settings, slackChannel: next };
    store.save();
    console.log('slack: channel changed', { from: before || null, to: next || null, by });
  }

  /**
   * @param {{project: string, channel: string, by: string}} args  an empty channel sends the project's pull requests
   *   to the console's channel again
   * @throws {Error}  shown on the page, for anything but a channel ID
   */
  function setProjectChannel({ project, channel: value, by }) {
    const next = checkChannel(value);
    const before = projectChannels()[project] ?? '';
    if (next === before) return;
    const { [project]: _, ...rest } = projectChannels();
    store.state.settings = { ...store.state.settings, projectSlackChannels: next ? { ...rest, [project]: next } : rest };
    store.save();
    console.log('slack: project channel changed', { project, from: before || null, to: next || null, by });
  }

  /**
   * One Slack Web API call with `token`, whatever Slack answers.
   * @returns {Promise<{status: number, answer: object|null, scopes: string[]|null}>}  `scopes` are the token's, from
   *   Slack's `x-oauth-scopes` header, where it sent one
   * @throws {Error}  when Slack could not be reached
   */
  async function send(token, method, body) {
    // Slack takes JSON for its write methods only: a read such as users.info goes as a query string.
    const res = READ_METHODS.has(method)
      ? await fetchImpl(`${API}${method}?${new URLSearchParams(body)}`, {
        headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      })
      : await fetchImpl(`${API}${method}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
    const answer = await res.json().catch(() => null);
    const header = res.headers?.get?.('x-oauth-scopes');
    return { status: res.status, answer, scopes: typeof header === 'string' ? header.split(',').map((s) => s.trim()).filter(Boolean) : null };
  }

  /** @returns {Promise<string|null>}  the saved bot token, or null while there is none */
  async function savedToken() {
    if (!secrets) return null;
    return (await secrets.read(SLACK_TOKEN_SECRET))?.trim() || null;
  }

  /**
   * One Slack Web API call as the bot. The token is read for each, so a new one from the Slack card takes effect
   * without a restart.
   * @param {string} method  e.g. `chat.postMessage`
   * @param {object} body
   * @param {string|null} [as]  a person's own token to call with, in place of the bot's
   * @returns {Promise<object|null>}  Slack's answer when it said ok; null with no token yet, or a refusal, logged
   * @throws {Error}  when Slack or Secrets Manager could not be reached, which is worth trying again
   */
  async function call(method, body, as = null) {
    // `as`: a person's own token, which posts as them (their pull request, prAnnouncer.mjs); the bot's otherwise.
    if (!secrets && !as) return null;
    const token = as ?? await savedToken();
    if (!token) {
      console.log('slack: no bot token yet, nothing sent', { method });
      return null;
    }
    const { status, answer } = await send(token, method, body);
    if (!answer?.ok) {
      console.warn('slack: call refused', { method, status, error: answer?.error ?? null });
      // Worth trying again, unlike a wrong token or a missing scope.
      if (answer?.error === 'ratelimited') throw new Error('slack: rate limited');
      return null;
    }
    return answer;
  }

  /**
   * Who a bot token is, by `auth.test`: the Slack card shows it, and checks a pasted token before keeping it.
   * @param {string|null} [token]  a token to check; the saved one without it
   * @returns {Promise<{ok: true, team: string|null, teamId: string|null, name: string|null, userId: string|null,
   *   url: string|null, scopes: string[]|null}|{ok: false, error: string}|null>}  null when no token is saved
   * @throws {Error}  when Slack or the secret store could not be reached, or Slack is rate limiting
   */
  async function identify(token = null) {
    const use = token ?? await savedToken();
    if (!use) return null;
    const { status, answer, scopes } = await send(use, 'auth.test', {});
    if (!answer?.ok) {
      if (answer?.error === 'ratelimited') throw new Error('slack: rate limited');
      console.warn('slack: call refused', { method: 'auth.test', status, error: answer?.error ?? null, saved: !token });
      return { ok: false, error: answer?.error ?? `HTTP ${status}` };
    }
    return { ok: true, team: answer.team ?? null, teamId: answer.team_id ?? null, name: answer.user ?? null, userId: answer.user_id ?? null, url: answer.url ?? null, scopes };
  }

  // The last channel list read, for each token, by a digest of it: kept CHANNELS_KEPT_MS.
  const channelLists = new Map();

  /**
   * The workspace's channels that are not archived, public and private, from `conversations.list`: the private ones
   * Slack lists are those the bot is in.
   * @returns {Promise<{list: {id: string, name: string, private: boolean, member: boolean}[], truncated: boolean}
   *   |{missingScope: true, needed: string[]}|{error: string}>}
   * @throws {Error}  when Slack could not be reached or is rate limiting
   */
  async function channelList(token) {
    const key = crypto.createHash('sha256').update(token).digest('hex');
    const kept = channelLists.get(key);
    if (kept && now() - kept.at < CHANNELS_KEPT_MS) return kept.value;
    const list = [];
    let cursor = '';
    for (let page = 0; page < LIST_PAGES; page += 1) {
      const { status, answer } = await send(token, 'conversations.list', {
        types: 'public_channel,private_channel', exclude_archived: 'true', limit: String(LIST_LIMIT), ...(cursor && { cursor }),
      });
      if (!answer?.ok) {
        if (answer?.error === 'ratelimited') throw new Error('slack: rate limited');
        console.warn('slack: call refused', { method: 'conversations.list', status, error: answer?.error ?? null, needed: answer?.needed ?? null });
        // An app made before the picker lacks these: the page falls back to the channel's ID.
        if (answer?.error === 'missing_scope') return { missingScope: true, needed: CHANNEL_SCOPES };
        return { error: answer?.error ?? `HTTP ${status}` };
      }
      list.push(...(answer.channels ?? []).filter((c) => c.id && !c.is_archived).map((c) => ({
        id: c.id, name: c.name ?? c.id, private: Boolean(c.is_private), member: Boolean(c.is_member),
      })));
      cursor = answer.response_metadata?.next_cursor ?? '';
      if (!cursor) break;
    }
    const value = { list, truncated: Boolean(cursor) };
    channelLists.set(key, { at: now(), value });
    console.log('slack: channel list read', { channels: list.length, truncated: value.truncated });
    return value;
  }

  /**
   * Channels whose name has `query`, for the channel picker: those the bot is in first, then by name.
   * @param {{query?: string, token?: string|null}} args  `token` is one pasted but not saved yet; the saved one without it
   * @returns {Promise<{found: {id: string, name: string, private: boolean, member: boolean}[], truncated: boolean, total: number}
   *   |{missingScope: true, needed: string[]}|{error: string}|null>}  at most CHANNEL_MATCHES; null with no token
   * @throws {Error}  when Slack could not be reached or is rate limiting
   */
  async function channels({ query = '', token = null } = {}) {
    const use = token ?? await savedToken();
    if (!use) return null;
    const all = await channelList(use);
    if (!all.list) return all;
    const want = String(query ?? '').trim().toLowerCase().replace(/^#/, '');
    const found = all.list
      .filter((c) => !want || c.name.toLowerCase().includes(want) || c.id.toLowerCase() === want)
      .sort((a, b) => Number(b.member) - Number(a.member) || a.name.localeCompare(b.name));
    return { found: found.slice(0, CHANNEL_MATCHES), truncated: all.truncated, total: found.length };
  }

  /** A new token, or none: the lists read with the old one are not its. */
  function forgetChannels() {
    channelLists.clear();
  }

  /**
   * The pull request's one line, `PR title #number` (the number linked to the PR), then its decision brief as a reply in that post's thread. The
   * reply is best effort: once the post is in, a brief Slack refuses or rate limits must not post the line again.
   * The channel is chosen once, before the post, so the brief and the mention land in the post's thread even when
   * the setting changes meanwhile.
   * @param {{title: string, url: string, tier?: string|null, brief?: string|null, mention?: string|null, project?: string|null, as?: string|null}} args  `as` is a person's own token, to post as them; `tier`
   *   as for `prMessage`; `brief` is Markdown, its quotes already through `plainText`; `mention` is the Slack member ID
   *   of the person to tag in the thread, after the brief; `project` is the pull request's project, whose own channel
   *   it goes to when it has one
   * @returns {Promise<{channel: string, ts: string|null}|null>}  where the post is, or null when Slack did not take it
   */
  async function postPr({ title, url, tier, brief = null, mention = null, project = null, as = null, onlyTo = null }) {
    const { channel: to, from } = channelFor(project);
    if (!to) return null;
    // A post as a person goes only where they agreed: a channel changed since they were asked (a project's own one cleared while it
    // was prepared, so the wider one applies) is not posted to.
    if (onlyTo && to !== onlyTo) {
      console.warn('slack: post as a person not sent, its channel changed since they agreed to it', { project });
      return null;
    }
    console.log('slack: pull request channel chosen', { project, channel: from });
    // No link preview: the line is the whole post, and GitHub's card under it doubled its height.
    const posted = await call('chat.postMessage', { channel: to, text: prMessage({ title, url, tier }), unfurl_links: false, unfurl_media: false }, as);
    if (!posted) return null;
    const post = { channel: to, ts: posted.ts ?? null };
    console.log('slack: pull request posted', { url, channel: to });
    if (!brief) return post;
    if (!posted.ts) {
      console.warn('slack: no thread to reply the decision brief in', { url });
      return post;
    }
    try {
      const replied = await reply({ channel: to, threadTs: posted.ts, markdown: brief, as });
      console.log('slack: decision brief replied in the thread', { url, replied });
      // A mention is plain `text`: mrkdwn documents `<@U…>`, which markdown_text does not.
      if (replied && MEMBER_RE.test(mention ?? '')) {
        const tagged = await call('chat.postMessage', { channel: to, thread_ts: posted.ts, text: `<@${mention}> this one is yours to decide.` }, as);
        console.log('slack: assignee mentioned in the thread', { url, user: mention, tagged: Boolean(tagged) });
      }
    } catch (err) {
      console.warn('slack: decision brief not replied', { url, message: String(err?.message ?? err).split('\n')[0] });
    }
    return post;
  }

  /**
   * What a session a GitHub Actions workflow started came to (workflowRuns.mjs), in its workflowSessions entry's
   * channel (`channel`), or else the project's: a line, with the report in its thread. The report is what the session's agent wrote, so nothing in it mentions anyone.
   * @param {{project: string, channel?: string|null, repo: string, workflow: string, conclusion: 'success'|'failure'|'error', costUsd: number|null,
   *   report: string, runUrl: string, sessionUrl: string|null}} args
   * @returns {Promise<boolean>}  false with no channel, or when Slack did not take it
   */
  async function postWorkflowResult({ project, channel: own = null, repo, workflow, conclusion, costUsd, report, runUrl, sessionUrl }) {
    // An entry's channel Slack refuses is not traded for the project's: its results were not meant to go there.
    const to = own || channelFor(project).channel;
    if (!to) return false;
    const mark = { success: '✅ passed', failure: '❌ failed', error: '⚠️ no result' }[conclusion] ?? conclusion;
    const name = workflow.split('/').pop().replace(/\.ya?ml$/, '');
    const links = [`<${runUrl}|workflow run>`, sessionUrl ? `<${sessionUrl}|session>` : null].filter(Boolean).join(' · ');
    const cost = Number.isFinite(costUsd) ? ` · $${costUsd.toFixed(2)}` : '';
    const posted = await call('chat.postMessage', { channel: to, text: `*${name}* on ${repo}: ${mark}${cost} · ${links}`, unfurl_links: false, unfurl_media: false });
    if (!posted) return false;
    console.log('slack: workflow result posted', { channel: to, workflow, conclusion });
    // By the ID Slack answered with: the entry may name the channel.
    if (posted.ts && report) await reply({ channel: posted.channel ?? to, threadTs: posted.ts, markdown: report.replace(/<([!@#])/g, '&lt;$1') });
    return true;
  }

  /**
   * A reply in a thread, as Markdown, which Slack renders itself. A long one goes in several replies.
   * @param {{channel: string, threadTs: string, markdown: string, as?: string|null}} args  `as`: a person's own token, to reply as them
   * @returns {Promise<boolean>}  whether Slack took every part
   */
  async function reply({ channel: to, threadTs, markdown, as = null }) {
    const parts = splitMarkdown(markdown);
    for (const part of parts) {
      if (!(await call('chat.postMessage', { channel: to, thread_ts: threadTs, markdown_text: part, unfurl_links: false }, as))) return false;
    }
    console.log('slack: thread reply posted', { channel: to, threadTs, parts: parts.length, chars: markdown.length });
    return true;
  }

  /**
   * A direct message from the bot: `user` is a Slack member ID, which chat.postMessage takes as the channel of the
   * bot's own conversation with that person (its Messages tab in Slack).
   * @param {{user: string, markdown: string}} args
   * @returns {Promise<boolean>}  whether Slack took it
   */
  async function dm({ user, markdown }) {
    if (!(await call('chat.postMessage', { channel: user, markdown_text: markdown, unfurl_links: false }))) return false;
    console.log('slack: direct message sent', { user, chars: markdown.length });
    return true;
  }

  /**
   * A message's link, by `chat.getPermalink` (no scope of its own): a reply's carries its thread's `thread_ts`.
   * @param {{channel: string, ts: string}} args
   * @returns {Promise<string|null>}  null when Slack refused, which `slack: call refused` says
   * @throws {Error}  when Slack could not be reached
   */
  async function permalink({ channel: to, ts }) {
    const answer = await call('chat.getPermalink', { channel: to, message_ts: ts });
    return typeof answer?.permalink === 'string' ? answer.permalink : null;
  }

  /**
   * A line only `user` sees, in answer to their shortcut: through its `response_url` (no token, and it works in a channel
   * the bot is not in), else `chat.postEphemeral`.
   * @param {{responseUrl?: string|null, channel: string, user: string, markdown: string}} args
   * @returns {Promise<boolean>}  whether Slack took it
   */
  async function ephemeral({ responseUrl = null, channel: to, user, markdown }) {
    // Both take mrkdwn `text`, whose links are `<url|label>`, not Markdown's.
    const text = String(markdown).replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s>|]+)\)/g, '<$2|$1>');
    if (responseUrl && RESPONSE_URL_RE.test(responseUrl)) {
      try {
        const res = await fetchImpl(responseUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text }),
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        });
        if (res.ok) return true;
        console.warn('slack: shortcut answer refused', { status: res.status });
      } catch (err) {
        console.warn('slack: shortcut answer not sent', { message: String(err?.message ?? err).split('\n')[0] });
      }
    }
    return Boolean(await call('chat.postEphemeral', { channel: to, user, text }));
  }

  /**
   * Best effort: a reaction that fails changes nothing else.
   * @returns {Promise<{ok: boolean, error: string|null}>}  `error` is Slack's (`invalid_name` for an emoji the workspace
   *   does not have, `already_reacted`), or why nothing was sent
   */
  async function react({ channel: to, ts, name }) {
    try {
      const token = await savedToken();
      if (!token) return { ok: false, error: 'no bot token yet' };
      const { status, answer } = await send(token, 'reactions.add', { channel: to, timestamp: ts, name });
      if (answer?.ok) return { ok: true, error: null };
      console.warn('slack: reaction not added', { channel: to, name, status, error: answer?.error ?? null });
      return { ok: false, error: answer?.error ?? 'refused' };
    } catch (err) {
      console.warn('slack: reaction not added', { channel: to, name, message: String(err?.message ?? err).split('\n')[0] });
      return { ok: false, error: 'unreachable' };
    }
  }

  /**
   * The messages of a thread, oldest first, as `conversations.replies` gives them (needs `channels:history`; the app has no
   * `groups:history`, so private channels are refused). Messages by bots and other subtypes (joins, edits' notices), but a
   * person's `file_share`, are left out, so the bot's own
   * answers are not among them. At most `THREAD_PAGES` calls, from the oldest message: a longer thread gives its first pages.
   * @param {{channel: string, threadTs: string, before?: string, after?: string, inclusive?: boolean}} args  `before` is a
   *   message `ts` the read stops short of; `after` one it starts after (both exclusive, unless `inclusive`)
   * @returns {Promise<{messages: {user: string, team: string|null, text: string, ts: string, files: SlackFile[]}[], truncated: boolean}|{error: string}>}
   *   `files`: the pictures attached to each message that the bot may download (`download`); others are left out
   *   `error` is Slack's (`missing_scope`, `thread_not_found`), or `no bot token yet`
   * @throws {Error}  when Slack could not be reached
   */
  async function thread({ channel: to, threadTs, before = null, after = null, inclusive = false }) {
    const token = await savedToken();
    if (!token) return { error: 'no bot token yet' };
    const all = [];
    let cursor = null;
    for (let page = 0; page < THREAD_PAGES; page++) {
      const query = { channel: to, ts: threadTs, limit: String(THREAD_PAGE_SIZE) };
      if (before) query.latest = before;
      if (after) { query.oldest = after; }
      if (inclusive) query.inclusive = 'true';
      if (cursor) query.cursor = cursor;
      const { status, answer } = await send(token, 'conversations.replies', query);
      if (!answer?.ok) {
        console.warn('slack: call refused', { method: 'conversations.replies', status, error: answer?.error ?? null });
        return { error: answer?.error ?? `status ${status}` };
      }
      for (const m of answer.messages ?? []) {
        // A picture someone shared comes as a plain message with `files`, or as a `file_share` one: both are a person's.
        if (m.bot_id || (m.subtype && m.subtype !== 'file_share') || !m.user || typeof m.text !== 'string') continue;
        all.push({ user: m.user, team: m.team ?? m.user_team ?? null, text: m.text, ts: m.ts, files: picturesOf(m.files) });
      }
      cursor = answer.response_metadata?.next_cursor || null;
      if (!cursor) break;
    }
    // `truncated`: Slack had more past the pages read, the newest of them, the question's own message among them.
    return { messages: all, truncated: Boolean(cursor) };
  }

  /**
   * A picture attached to a message, read as the bot: the console downloads it and hands it to the session, which never
   * holds the token. Only from Slack's own file host, never following a redirect anywhere else with the token. Needs
   * `files:read`: without it Slack answers with its sign-in page, which is refused here as not a picture.
   * @param {SlackFile} file  one of `thread`'s
   * @returns {Promise<{bytes: Buffer, type: string}|{error: string}>}
   * @throws {Error}  when Slack could not be reached
   */
  async function download(file, { maxBytes = MAX_PICTURE_BYTES } = {}) {
    const token = await savedToken();
    if (!token) return { error: 'no bot token yet' };
    if (!filesHost(file?.url)) return { error: 'not on Slack\'s file host' };
    if (file.size > maxBytes) return { error: 'too big' };
    let url = file.url;
    let res;
    for (let hops = 0; ; hops++) {
      res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'manual', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (res.status < 300 || res.status >= 400) break;
      const next = res.headers?.get?.('location') ? new URL(res.headers.get('location'), url).href : null;
      if (hops >= 2 || !filesHost(next)) return { error: `redirected away from Slack's file host (status ${res.status})` };
      url = next;
    }
    const type = String(res.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!res.ok) return { error: `status ${res.status}` };
    if (!PICTURE_TYPES.has(type)) return { error: type === 'text/html' ? 'Slack sent a page, not the file: the app may lack files:read' : `not a picture (${type || 'no type'})` };
    if (Number(res.headers?.get?.('content-length') ?? 0) > maxBytes) return { error: 'too big' };
    const bytes = await readCapped(res, maxBytes);
    if (!bytes) return { error: 'too big' };
    if (!bytes.length) return { error: 'empty' };
    return { bytes, type };
  }

  function personOf(u) {
    const profile = u.profile;
    return {
      id: u.id ?? null,
      name: profile?.display_name || profile?.real_name || u.name || null,
      handle: u.name ?? null,
      member: !u.is_restricted && !u.is_ultra_restricted && !u.is_bot && !u.deleted && !u.is_stranger,
      // Someone the console can DM: a guest can be, a bot or a deactivated account cannot.
      reachable: Boolean(u.id) && !u.is_bot && !u.deleted && u.id !== 'USLACKBOT',
      team: u.team_id ?? null,
    };
  }

  /**
   * @returns {Promise<{id: string|null, name: string|null, handle: string|null, member: boolean, reachable: boolean, team: string|null}|null>}
   *   who the person is, or null when Slack would not say. `member` is a full member of the workspace: not a guest, a
   *   bot, a deactivated account, or someone from another organization in a shared channel
   * @throws {Error}  when Slack could not be reached
   */
  async function person(user) {
    const u = (await call('users.info', { user }))?.user;
    return u ? personOf(u) : null;
  }

  /**
   * Needs the `users:read.email` scope.
   * @returns {Promise<ReturnType<typeof personOf>|null>}  null when nobody has the email, or Slack refused (the
   *   scope missing, say), which `slack: call refused` says
   * @throws {Error}  when Slack could not be reached
   */
  async function personByEmail(email) {
    const u = (await call('users.lookupByEmail', { email }))?.user;
    return u ? personOf(u) : null;
  }

  /**
   * Active, non-bot members from `users.list`, at most `LIST_PAGES` calls: Slack cannot search, so the console filters
   * what it gets.
   * @returns {Promise<{list: ReturnType<typeof personOf>[], truncated: boolean}|null>}  null when Slack refused (the
   *   token or scope); `truncated` when the workspace has more members than those calls return
   * @throws {Error}  when Slack could not be reached or is rate limiting
   */
  async function people() {
    const list = [];
    let cursor = '';
    for (let page = 0; page < LIST_PAGES; page += 1) {
      const answer = await call('users.list', { limit: String(LIST_LIMIT), ...(cursor && { cursor }) });
      if (!answer) return null;
      list.push(...(answer.members ?? []).filter((u) => !u.deleted && !u.is_bot && u.id !== 'USLACKBOT').map((u) => ({
        ...personOf(u), realName: u.profile?.real_name ?? null, displayName: u.profile?.display_name ?? null,
      })));
      cursor = answer.response_metadata?.next_cursor ?? '';
      if (!cursor) break;
    }
    console.log('slack: member list read', { members: list.length, truncated: Boolean(cursor) });
    return { list, truncated: Boolean(cursor) };
  }

  /**
   * @param {string} handle  without the @; compared with the Slack username and display name, ignoring case
   * @returns {Promise<ReturnType<typeof personOf>|null>}
   * @throws {Error}  when Slack could not be reached
   */
  async function personByHandle(handle) {
    const want = String(handle).toLowerCase();
    return (await people())?.list.find((u) => [u.handle, u.displayName].some((n) => n && n.toLowerCase() === want)) ?? null;
  }

  /**
   * @param {string} query  part of a name or handle, ignoring case
   * @returns {Promise<{found: {id: string, name: string|null, handle: string|null}[], truncated: boolean}|null>}  at
   *   most 10 matches; null when Slack refused
   */
  async function search(query) {
    const want = String(query ?? '').trim().toLowerCase().replace(/^@/, '');
    const all = await people();
    if (!all) return null;
    if (!want) return { found: [], truncated: all.truncated };
    const found = all.list
      .filter((u) => [u.name, u.handle, u.realName, u.displayName].some((n) => n && n.toLowerCase().includes(want)))
      .slice(0, 10).map(({ id, name, handle }) => ({ id, name, handle }));
    return { found, truncated: all.truncated };
  }

  return {
    // A project's own channel is somewhere to post even while the console's is empty.
    get available() { return Boolean(secrets && (channel() || Object.values(projectChannels()).some(Boolean))); },
    canReply: Boolean(secrets),
    view: () => ({ channel: channel(), canPost: Boolean(secrets) }),
    projectChannel: (project) => projectChannels()[project] ?? '',
    channelFor,
    checkChannel,
    setChannel,
    setProjectChannel,
    postPr,
    postWorkflowResult,
    reply,
    dm,
    react,
    permalink,
    ephemeral,
    thread,
    download,
    person,
    personByEmail,
    personByHandle,
    search,
    identify,
    channels,
    forgetChannels,
  };
}
