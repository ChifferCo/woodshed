// Woodshed's settings, each read by its current name alone. Their names from before the project was called Woodshed are
// no longer read (docs/reference.md, "Renamed variables"), and a console given one refuses to start (refuseRetiredNames):
// running as if it were unset would drop a sign-in setting without a word, and open the console to its first visitor.

const RETIRED_PREFIX = 'WOODSHED_CLOUD_';

// Every setting, without its prefix.
export const SETTINGS = Object.freeze([
  'ACTIONS_WORKFLOWS', 'APP_DOMAIN', 'APP_PORTS', 'CHECKOUT', 'CLI_INSTALL', 'CONSOLE_NAME', 'CONSOLE_URL', 'DATABASES', 'DB_ENV_SECRETS', 'ECS_CLUSTER',
  'ECS_DB_ADMIN_TASK_DEFINITION', 'ECS_LOG_GROUP', 'ECS_SECURITY_GROUP', 'ECS_SUBNETS', 'ECS_TASK_DEFINITION',
  'FALLBACK_POLL_SECONDS', 'GITHUB_APP_ID', 'GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_KEY_FILE',
  'GITHUB_BROKER_TOKEN_FILE', 'GITHUB_BROKER_URL', 'HOMES_BUCKET', 'HOST', 'HOSTS', 'IDLE_HOURS', 'IMAGE',
  'INSTALL_SECRETS', 'LABEL', 'LAUNCHER', 'LIFETIME_HOURS', 'LOCAL_LOGIN', 'MAX_SESSIONS', 'POLL_GITHUB',
  'POLL_SECONDS', 'PORT', 'PROJECTS', 'PROJECT_FILES_DIR', 'PUBLIC_URL', 'REPO', 'REQUIRE_SIGN_IN', 'RUNS_ON_NAME', 'SECRET_PREFIX',
  'SESSION_API_HOST', 'SESSION_API_PORT', 'SESSION_CPUS', 'SESSION_ENV_FILE', 'SESSION_MEMORY', 'STATE_DIR',
  'SUPERVISED', 'TLS_ASK_PORT', 'TRUSTED_IDENTITY_SECRET', 'TUNNEL_MONGO', 'TUNNEL_POSTGRES', 'WEBHOOK_FUNCTION',
  'WEBHOOK_QUEUE',
]);

// Two plain renames would land on a name a session already has with another meaning: WOODSHED_INSTALL_SECRETS lists
// the install secrets' variables, and WOODSHED_CONSOLE_URL is the session API's address.
const RENAMES = Object.freeze({
  INSTALL_SECRETS: 'WOODSHED_INSTALL_SECRET_PAIRS',
  CONSOLE_URL: 'WOODSHED_CONSOLE_WEB_URL',
});

/** @param {string} name  the setting without its prefix, as `CONSOLE_NAME` @returns {string} its current name */
export function currentName(name) {
  return RENAMES[name] ?? `WOODSHED_${name}`;
}

/**
 * @param {Record<string, string|undefined>} env
 * @param {string} name  the setting without its prefix, as `CONSOLE_NAME`
 * @returns {string|undefined}  its value, even empty, when it is set
 */
export function envValue(env, name) {
  if (!SETTINGS.includes(name)) throw new Error(`envValue: ${name} is not one of Woodshed's settings`);
  return env[currentName(name)];
}

/** @param {string} key @returns {boolean}  whether this variable is one of the settings */
export function isSettingName(key) {
  return SETTINGS.some((name) => key === currentName(name));
}

/** @param {Record<string, string|undefined>} env @returns {string[]}  the variables set under the retired prefix, sorted */
export function retiredNames(env) {
  return Object.keys(env).filter((key) => key.startsWith(RETIRED_PREFIX) && env[key] !== undefined).sort();
}

/** @param {string} key  a variable by the retired prefix @returns {string}  what it is called now */
function nowName(key) {
  const name = key.slice(RETIRED_PREFIX.length);
  return SETTINGS.includes(name) ? currentName(name) : `WOODSHED_${name}`;
}

let saidIgnored = false;

/**
 * Throws, naming each variable and what it is called now (never a value), when the environment still has one by the
 * retired prefix whose current name is not set: a console must not start without what it said, such as
 * WOODSHED_REQUIRE_SIGN_IN. One whose current name is set loses nothing, since the current one is read: Terraform wrote
 * every setting under both names into a base box's compose file until the next apply, which a console-only redeploy
 * does not wait for. Those are said once, by name, and the console starts.
 * @param {Record<string, string|undefined>} env
 */
export function refuseRetiredNames(env) {
  const names = retiredNames(env);
  const unmatched = names.filter((key) => env[nowName(key)] === undefined);
  const matched = names.filter((key) => env[nowName(key)] !== undefined);
  if (matched.length && !saidIgnored) {
    saidIgnored = true;
    console.warn('config: retired variables ignored, their current names are set', { names: matched });
  }
  if (!unmatched.length) return;
  const renames = unmatched.map((key) => `${key} is ${nowName(key)}`);
  throw new Error(`these settings still have their names from before Woodshed was called Woodshed, which are no longer read: ${renames.join(', ')}. Rename them, then start again (docs/reference.md, "Renamed variables")`);
}
