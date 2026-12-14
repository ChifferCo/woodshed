// What a link on a todo points at (todos.mjs): a GitHub issue or pull request, a Slack message or thread, a Notion
// page, or any other web page. Read from the URL alone, with no call to anyone, so a link is known the moment it is
// pasted; what it says now (an issue's state, a thread's replies) is read later by whoever needs it.

const GITHUB_RE = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/(issues|pull)\/(\d{1,9})(?:[/?#].*)?$/;
// https://<workspace>.slack.com/archives/<channel>/p<ts without its dot>[?thread_ts=<ts>&cid=<channel>]
const SLACK_RE = /^https:\/\/([a-z0-9-]{1,80})\.slack\.com\/archives\/([A-Z0-9]{6,20})\/p(\d{10})(\d{6})(?:\?(.*))?$/;
// https://www.notion.so/<workspace>/<Title-words>-<32 hex>, notion.so/<32 hex>, app.notion.com/p/<32 hex>, notion.site
const NOTION_RE = /^https:\/\/(?:www\.)?(?:notion\.so|app\.notion\.com|[a-z0-9-]+\.notion\.site)\/(.*)$/;
const NOTION_ID_RE = /([0-9a-f]{32})(?:[?#].*)?$/;

export const LINK_KINDS = ['github', 'slack', 'notion', 'web'];
export const MAX_URL = 2000;

function shown(message, status = 400) {
  return Object.assign(new Error(message), { shown: true, status });
}

/**
 * @param {string} raw  a URL as pasted
 * @returns {{url: string, kind: 'github'|'slack'|'notion'|'web', label: string, ref: object}}
 *   ref: github {repo, number, type: 'issue'|'pull'}; slack {workspace, channel, ts, threadTs}; notion {pageId}; web {}
 */
export function parseLink(raw) {
  const url = String(raw ?? '').trim();
  if (!url) throw shown('a link is a URL');
  if (url.length > MAX_URL) throw shown(`a link is at most ${MAX_URL} characters`);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw shown('a link is a URL, such as https://github.com/acme/web/issues/12');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw shown('a link starts with https://');
  if (parsed.username || parsed.password) throw shown('a link holds no user name or password');

  const gh = GITHUB_RE.exec(url);
  if (gh) {
    const [, owner, name, path, number] = gh;
    const type = path === 'pull' ? 'pull' : 'issue';
    const repo = `${owner}/${name}`;
    return { url, kind: 'github', label: `${repo} #${number}`, ref: { repo, number: Number(number), type } };
  }

  const slack = SLACK_RE.exec(url);
  if (slack) {
    const [, workspace, channel, secs, micros, query] = slack;
    const ts = `${secs}.${micros}`;
    const threadTs = new URLSearchParams(query ?? '').get('thread_ts');
    const thread = /^\d{10}\.\d{6}$/.test(threadTs ?? '') ? threadTs : ts;
    return { url, kind: 'slack', label: `Slack ${channel}`, ref: { workspace, channel, ts, threadTs: thread } };
  }

  const notion = NOTION_RE.exec(url);
  if (notion) {
    const id = NOTION_ID_RE.exec(notion[1].split(/[?#]/)[0])?.[1] ?? null;
    if (id) {
      // The page's title words come before its id in the last segment: Title-words-<id>.
      const last = notion[1].split(/[?#]/)[0].split('/').pop();
      const slug = last.endsWith(id) ? last.slice(0, -id.length) : '';
      const words = slug.replace(/-/g, ' ').trim();
      return { url, kind: 'notion', label: words ? `Notion: ${words}` : 'Notion page', ref: { pageId: id } };
    }
  }

  return { url, kind: 'web', label: parsed.host, ref: {} };
}
