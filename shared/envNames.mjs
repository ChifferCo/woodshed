// Woodshed's settings, each read by its current name alone. Their names from before the project was called Woodshed are
// no longer read (docs/reference.md, "Renamed variables"): a console given one runs as if it were unset.

// Every setting, without its prefix.
export const SETTINGS = Object.freeze([
  'ACTIONS_WORKFLOWS', 'APP_DOMAIN', 'APP_PORTS', 'CHECKOUT', 'CONSOLE_NAME', 'CONSOLE_URL', 'DATABASES', 'DB_ENV_SECRETS', 'ECS_CLUSTER',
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
