// The macOS app's updates, on Electron's own autoUpdater (Squirrel.Mac) and a static JSON file each release carries
// (updateFeed.mjs), so the app needs no update service and no dependency. Squirrel installs only an app signed by the
// same developer as the one running, whatever the file says. Kept free of Electron so `node --test` checks it.

// Often enough for an app left open for weeks; a check is one small file.
export const CHECK_MS = 6 * 60 * 60_000;

/**
 * Where this build looks for updates: only a macOS app built for a release has an address in its package.json
 * (`updateFeed`, README.md, "Releasing the macOS app"). A run from a checkout, one built by hand and the other systems' builds never look.
 * @param {{platform: string, packaged: boolean, pkg: {updateFeed?: unknown}}} build
 * @returns {string|null}
 */
export function updateFeedOf({ platform, packaged, pkg }) {
  if (platform !== 'darwin' || !packaged || typeof pkg?.updateFeed !== 'string') return null;
  try {
    const url = new URL(pkg.updateFeed);
    // Plain http is the release check's own feed, on the machine that runs it.
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    return url.protocol === 'https:' || local ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The app menu's update item, for each state.
 * @param {{state: string, version?: string}} status
 */
export function updateItem({ state, version }) {
  if (state === 'checking') return { label: 'Checking for Updates…', enabled: false };
  if (state === 'downloading') return { label: 'Downloading Update…', enabled: false };
  if (state === 'ready') return { label: version ? `Restart to Update to ${version}` : 'Restart to Update', enabled: true };
  return { label: 'Check for Updates…', enabled: true };
}

/**
 * @param {{
 *   updater: import('electron').AutoUpdater, feed: string,
 *   onChange: (status: {state: string, version?: string}) => void,
 *   onAnswer: (answer: {found: false, error?: string}) => void,
 *   log?: Pick<Console, 'log'|'warn'>,
 * }} deps  `onAnswer` is told how a check the person asked for ended when it found nothing to install; the checks the
 *   app makes by itself end quietly, in the log alone
 */
export function createUpdates({ updater, feed, onChange, onAnswer, log = console }) {
  let status = { state: 'idle' };
  let asked = false;
  const become = (next) => { status = next; onChange(status); };
  const ended = (error) => {
    // An update already downloaded stays ready, whatever is said after it.
    if (status.state === 'ready') return;
    const answer = asked;
    asked = false;
    become({ state: 'idle' });
    if (answer) onAnswer({ found: false, ...(error ? { error } : {}) });
  };
  const failed = (err) => {
    const why = err?.message || String(err);
    log.warn('woodshed-desktop: update failed', { why });
    ended(why);
  };

  updater.on('update-available', () => become({ state: 'downloading' }));
  updater.on('update-not-available', () => ended());
  updater.on('error', failed);
  updater.on('update-downloaded', (_event, _notes, name) => {
    asked = false;
    log.log('woodshed-desktop: update downloaded', { version: name });
    become({ state: 'ready', version: name || undefined });
  });
  updater.setFeedURL({ url: feed, serverType: 'json' });

  return {
    status: () => status,
    /** @param {{byPerson?: boolean}} [how] */
    check({ byPerson = false } = {}) {
      if (byPerson) asked = true;
      // Asked twice, the updater downloads twice.
      if (status.state !== 'idle') return;
      become({ state: 'checking' });
      try {
        updater.checkForUpdates();
      } catch (err) {
        failed(err);
      }
    },
    /** Closes the app, installs the update and opens it again. */
    install() {
      if (status.state === 'ready') updater.quitAndInstall();
    },
  };
}
