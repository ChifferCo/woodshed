// The environment askInImage.mjs gives the session image: what the ECS task definition gives an AWS session
// (../terraform/ecs.tf), so a start can be tried before it ships.
/**
 * @param {{installSecrets?: {variable: string}[]}} opts  the installation's install secrets (config.mjs's installSecrets)
 * @returns {string[]}  the task definition's secrets, by the variable each arrives in (ecs.tf's session_secrets)
 */
export function taskDefinitionSecrets({ installSecrets = [] }) {
  return installSecrets.map(({ variable }) => variable);
}

/**
 * @param {{installSecrets?: {variable: string}[], port: number, host?: string}} opts  `host` is where the container
 *   reaches this computer: host.docker.internal, or this container's own address where Docker is the machine's
 * @returns {Record<string, string>}  the session API on the host, each secret with a value the entrypoint must unset
 *   for an ask, and WOODSHED_INSTALL_SECRETS when there are install secrets. No database or shared service: an ask
 *   reads none (runAsk in session/entrypoint.sh)
 */
export function taskDefinitionEnv({ installSecrets = [], port, host = 'host.docker.internal' }) {
  const installVariables = installSecrets.map(({ variable }) => variable).sort().join(' ');
  return {
    WOODSHED_CONSOLE_URL: `http://${host}:${port}`,
    ...(installVariables ? { WOODSHED_INSTALL_SECRETS: installVariables } : {}),
    ...Object.fromEntries(taskDefinitionSecrets({ installSecrets }).map((name) => [name, 'ASK_IN_IMAGE=must-be-unset'])),
  };
}

/**
 * @param {{installSecrets?: {variable: string}[]}} opts
 * @returns {string}  an extended regex matching a line of `tmux show-environment` that still holds one of the secrets
 */
export function leakPattern(opts) {
  return `^(${[...taskDefinitionSecrets(opts), 'GH_TOKEN'].join('|')})=`;
}
