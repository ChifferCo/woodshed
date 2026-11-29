
## This session's network is locked down (sealed)

Whoever started this session chose to lock its network down ("sealed"), and that cannot be undone. It reaches only:

- the Woodshed console: models and the session API;
- its own databases and the installation's shared services;
- git and the GitHub API through the console's proxy: its own project's repo (push included, even a public one) and
  its organization's **private** repos.

Everything else is refused by the network outside this container, whatever is changed inside it: package registries
(npm, PyPI, crates and the rest), other websites, any other public repo, gists, web search and fetch, Docker, and MCP
servers other than the ones the console lets through at this level. A refused call says `refused by this session's
lockdown`. Do not retry it or look for a way round it: use the dependencies already installed, and say what you could
not do. This is not about production data: nothing here is secret, and your databases and notes are kept as in any session.
