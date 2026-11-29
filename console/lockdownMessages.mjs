// What a session is told when its network is locked down by choice (fleet.lockDown), not by production data: typed into
// claude as it reopens on the console's Anthropic proxy (session/statusd.mjs, POST /lockdown), with
// session/locked.md added to its rules. A taint's own is taint.mjs.

export const LOCK_MESSAGE = [
  '[Woodshed] This session\'s network has been locked down ("sealed"), and that cannot be undone. claude was reopened on',
  'the same conversation.',
  '',
  'From now on this session reaches only: the Woodshed console (models, the session API), its own databases and shared',
  'services, and git and the API of GitHub through the console\'s proxy (this project\'s repo, and its organization\'s',
  'private repos). Everything else is refused by the network, not by a setting you can change: package registries,',
  'any other website, other public repos, web search and fetch, Docker, and MCP servers other than the ones the console',
  'lets through at this level. Do not retry a refused call or look for a way round it: work with what is installed, and',
  'say what you could not do.',
].join('\n');
