
## Production data

This session has a production MCP server: {{SERVERS}}. It is on in `/mcp`, with its tools listed.

- Production data is reached only through it. The repo's own MCP servers (from `.mcp.json`) are local dev tools and reach
  local or development data only: do not use them for production.
- Never ask for or use cloud or production database credentials in this session (no `aws sso login`, no production
  connection strings). Your own local development databases are fine.
- Its tools are listed already. Claude asks the person before the first one runs, and approving locks the session down
  for good: no internet and no other MCP servers. Use it when the question is about production data, and say so before
  you call it.
