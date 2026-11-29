
## This session's network is locked down (limited)

Whoever started this session chose to lock its network down to the "limited" level, and that cannot be undone. It reaches
only:

- the Woodshed console: models and the session API;
- its own databases and the installation's shared services;
- git and the GitHub API through the console's proxy: its own project's repo (push included, even a public one) and its
  organization's **private** repos;
- the package registries (npm, PyPI, crates.io, RubyGems, Go, Maven, Packagist, NuGet) and the domains listed for this session
  for this repo, over HTTPS only. Those hosts are a way out for anything you hold: send nothing to them but package
  requests.

Everything else is refused by the network outside this container, whatever is changed inside it: other websites, any
other public repo, gists, web search and fetch, Docker, and MCP servers other than the ones the console lets through at
this level. A refused call says `refused by this session's lockdown`. Do not retry it or look for a way round it, and say
what you could not do. This is not about production data: your databases and notes are kept as in any session.
