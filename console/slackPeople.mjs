// Which Slack user each GitHub handle is, so the console can DM people later. Kept in state.json under
// `slackAccounts`, by lowercase handle, apart from `people` (userSettings.mjs) which Remove My Woodshed deletes:
//   { slackId, name, how: 'email' | 'manual', checkedAt, confirmed?: {by, at}, declined?: [slackId] }
// A link matched by email decides whose Claude a question from Slack spends only once it is confirmed, by the person
// on My settings or by an admin on People: Slack can give a work email to someone new while the old holder keeps it on
// GitHub, and the match would then point at the wrong person. A link set by hand is an admin's, so confirmed already.
// The person saying it is not them drops the link and keeps that Slack user in `declined`, which no match links again.
// A link is made when someone signs in, from the email on their GitHub account (`users.lookupByEmail`, which needs
// the bot's `users:read.email` scope), or set by hand on the People page. A link set by hand is never touched by the
// automatic match. Nothing here fails a sign-in, and nothing here sends a message.

import logins from './public/logins.cjs';
const { loginKey } = logins;

const REFRESH_MS = 24 * 3_600_000;
// A Slack member ID, as the profile's "Copy member ID" gives it. A digit is required so a name such as `william` is not one.
const ID_RE = /^[UW](?=[A-Z0-9]*\d)[A-Z0-9]{6,}$/i;
const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

function shown(message) {
  return Object.assign(new Error(message), { shown: true });
}

/**
 * @param {{store: {state: object, save: () => void}, slack: {person: Function, personByEmail: Function, personByHandle: Function}|null,
 *          now?: () => number}} deps  `slack` is null where the console has no Slack
 */
export function createSlackPeople({ store, slack, now = Date.now }) {
  function accounts() {
    store.state.slackAccounts ??= {};
    return store.state.slackAccounts;
  }

  const keyOf = loginKey;

  /** @returns {string|null}  the Slack user ID, for a direct message (assigneePings.mjs) */
  function slackUserFor(login) {
    return (login && accounts()[keyOf(login)]?.slackId) || null;
  }

  /** @returns {string|null}  the GitHub handle (lowercase) linked to this Slack user, or null for none */
  function loginFor(slackId) {
    if (!slackId) return null;
    return Object.entries(accounts()).find(([, a]) => a?.slackId === slackId)?.[0] ?? null;
  }

  /**
   * The GitHub handle linked to this Slack user, only when exactly one is: whose Claude a question runs on
   * (fleet.mjs, askPlan). A manual link can leave one Slack ID under two handles, and the first of them would spend
   * the wrong person's plan, so two or more is none.
   * @returns {string|null}
   */
  function onlyLoginFor(slackId) {
    if (!slackId) return null;
    const found = Object.entries(accounts()).filter(([, a]) => a?.slackId === slackId).map(([login]) => login);
    if (found.length > 1) console.warn('slackPeople: one Slack user linked to several GitHub handles, none used', { slackId, handles: found.length });
    return found.length === 1 ? found[0] : null;
  }

  const isConfirmed = (link) => link?.how === 'manual' || Boolean(link?.confirmed);

  /**
   * Whose Claude a question asked by this Slack user may run on (fleet.mjs, askPlan): the handle linked to it alone, and
   * whether that link is confirmed. Null for none, or for two handles under one Slack ID.
   * @returns {{login: string, confirmed: boolean}|null}
   */
  function askerFor(slackId) {
    const login = onlyLoginFor(slackId);
    return login ? { login, confirmed: isConfirmed(accounts()[login]) } : null;
  }

  /** @returns {Record<string, {slackId: string, name: string|null, how: string, confirmed: boolean}>}  the links of these handles */
  function links(logins) {
    const out = {};
    for (const login of logins) {
      const known = accounts()[keyOf(login)];
      if (known?.slackId) out[login] = { slackId: known.slackId, name: known.name ?? null, how: known.how, confirmed: isConfirmed(known) };
    }
    return out;
  }

  /** @returns {{slackId: string, name: string|null, how: string, confirmed: boolean}|null}  one person's own link, for My settings */
  function linkOf(login) {
    return links([login])[login] ?? null;
  }

  /**
   * Confirms a link matched by email: the person on My settings, or an admin on People. A link by hand needs none.
   * @param {{login: string, by: string, slackId?: string}} args  `slackId`: the link the page showed, so a match made
   *   again meanwhile (another Slack user) is not confirmed unseen
   * @throws {Error}  `shown` when there is no such link
   */
  function confirm({ login, by, slackId = null }) {
    const key = keyOf(login);
    const known = accounts()[key];
    if (!known?.slackId) throw shown(`@${login} has no Slack link to confirm`);
    if (slackId && known.slackId !== slackId) throw shown('the Slack link changed since the page was drawn: reload it');
    if (isConfirmed(known)) return linkOf(login);
    accounts()[key] = { ...known, confirmed: { by, at: now() } };
    store.save();
    console.log('slackPeople: link confirmed', { login, by, self: keyOf(by) === key });
    return linkOf(login);
  }

  /**
   * The person says a link matched by email is not them: it goes, and that Slack user is never matched to them again.
   * @param {{login: string, slackId?: string}} args
   * @throws {Error}  `shown` when there is no link matched by email
   */
  function decline({ login, slackId = null }) {
    const key = keyOf(login);
    const known = accounts()[key];
    if (!known?.slackId || known.how !== 'email') throw shown('there is no Slack link matched by email to turn down');
    if (slackId && known.slackId !== slackId) throw shown('the Slack link changed since the page was drawn: reload it');
    accounts()[key] = { checkedAt: now(), declined: [...new Set([...(known.declined ?? []), known.slackId])] };
    store.save();
    console.log('slackPeople: link turned down by its person', { login });
  }

  /**
   * Looks the person up by the emails on their GitHub account, at most once a day. Never throws.
   * @param {{login: string, emails: () => Promise<string[]>}} args  `emails` is only called when a look is due
   * @returns {Promise<'linked'|'unmatched'|'manual'|'skipped'>}
   */
  async function matchOnSignIn({ login, emails }) {
    const key = keyOf(login);
    const known = accounts()[key];
    if (known?.how === 'manual') return 'manual';
    if (!slack) return 'skipped';
    if (known && now() - known.checkedAt < REFRESH_MS) return 'skipped';
    try {
      const { found, inactive } = await lookUpByEmails(await emails());
      // A link saved by hand while Slack was being asked wins.
      if (accounts()[key]?.how === 'manual') return 'manual';
      const declined = accounts()[key]?.declined ?? known?.declined;
      if (found && declined?.includes(found.id)) {
        // The person said this Slack user is not them: no link, whatever the email says.
        accounts()[key] = { checkedAt: now(), declined };
        store.save();
        console.log('slackPeople: match turned down before, not linked', { login });
        return 'unmatched';
      }
      if (found) {
        // The same Slack user keeps its confirmation; another one starts unconfirmed.
        const kept = known?.slackId === found.id && known.confirmed ? { confirmed: known.confirmed } : {};
        accounts()[key] = { slackId: found.id, name: found.name, how: 'email', checkedAt: now(), ...kept, ...(declined ? { declined } : {}) };
        store.save();
        console.log('slackPeople: linked by email', { login });
        return 'linked';
      }
      // No answer keeps an earlier link, as a missing scope looks like no match; a bot or deactivated account drops it.
      accounts()[key] = known?.slackId && !inactive ? { ...known, checkedAt: now() } : { checkedAt: now(), ...(known?.declined ? { declined: known.declined } : {}) };
      store.save();
      console.log('slackPeople: no Slack user for the email', { login, inactive });
      return 'unmatched';
    } catch (err) {
      console.warn('slackPeople: match not made', { login, message: String(err?.message ?? err).split('\n')[0] });
      return 'unmatched';
    }
  }

  async function lookUpByEmails(emails) {
    let inactive = false;
    for (const email of emails) {
      const user = await slack.personByEmail(email);
      if (user?.reachable) return { found: user, inactive };
      if (user) inactive = true;
    }
    return { found: null, inactive };
  }

  /**
   * A link by hand, which automatic matching never overwrites. An empty value takes the link away, so the next
   * sign-in matches again.
   * @param {{login: string, value: string, by: string}} args  `value` is a member ID or an @handle
   * @returns {Promise<{slackId: string, name: string|null}|null>}
   * @throws {Error}  `shown` for a value Slack does not know; anything else when Slack could not be reached
   */
  async function setManual({ login, value, by }) {
    const key = keyOf(login);
    const text = String(value ?? '').trim();
    // A Slack user the person turned down stays so through an admin's links, set or taken away: My settings said it
    // would never be matched to them again.
    const declined = accounts()[key]?.declined;
    if (!text) {
      if (declined) accounts()[key] = { checkedAt: 0, declined };
      else delete accounts()[key];
      store.save();
      console.log('slackPeople: link removed', { login, by });
      return null;
    }
    if (!slack) throw shown('this console has no Slack');
    const user = await resolve(text);
    if (!user?.reachable) throw shown(`Slack has no active user ${text}: give a member ID such as U01ABC2DEF3 (profile, "Copy member ID") or an @handle`);
    accounts()[key] = { slackId: user.id, name: user.name, how: 'manual', checkedAt: now(), ...(declined ? { declined } : {}) };
    store.save();
    console.log('slackPeople: linked by hand', { login, by });
    return { slackId: user.id, name: user.name };
  }

  async function resolve(text) {
    const bare = text.replace(/^@/, '');
    if (ID_RE.test(text)) return slack.person(text.toUpperCase());
    if (text.startsWith('@') && HANDLE_RE.test(bare)) return slack.personByHandle(bare);
    if (ID_RE.test(bare)) return slack.person(bare.toUpperCase());
    return null;
  }

  /**
   * @returns {Promise<{found: {id: string, name: string|null, handle: string|null}[], truncated: boolean}>}  Slack members matching part of a name
   * @throws {Error}  `shown` when Slack would not list its members
   */
  async function search({ query }) {
    if (!slack) throw shown('this console has no Slack');
    const result = await slack.search(query);
    if (!result) throw shown('Slack would not list its members: the bot needs the users:read scope');
    return result;
  }

  return { slackUserFor, loginFor, onlyLoginFor, askerFor, links, linkOf, confirm, decline, matchOnSignIn, setManual, search };
}
