# op-mcp

op-mcp is a CLI and MCP server that lets an AI agent send Open Payments payments from your wallet. You approve a spending limit once (a grant, optionally repeating, e.g. 20 per week). The agent can then call `pay` and `list_contacts`, and can't spend beyond that limit.

## Setup

1. Create a test wallet at https://wallet.interledger-test.dev and add a developer key in the account settings. Download the private key and note the key id.
2. Save your config:

   ```
   op-mcp setup --wallet <wallet address or $pointer> --key-id <key id> --private-key <path to private key PEM>
   ```

3. Approve a spending limit (opens your browser):

   ```
   op-mcp grant --limit 20 --interval P1W
   ```

   `op-mcp grant --show` prints the saved grant.

4. Add people you want to pay:

   ```
   op-mcp contacts add bob https://wallet.example/bob
   ```

## Connect an agent

Claude Desktop, in the MCP servers config:

```json
{
  "mcpServers": {
    "op-mcp": { "command": "op-mcp", "args": ["mcp"] }
  }
}
```

Claude Code:

```
claude mcp add op-mcp -- op-mcp mcp
```

Tools: `list_contacts` and `pay` (wallet address or `$pointer`, plus an amount in your wallet's currency).

## Files

Everything lives in `~/.op-mcp/` (mode 0700). Set `OP_MCP_HOME` to use another folder.

- `config.json`: wallet address, key id, path to the private key (the key itself is never copied)
- `grant.json`: the approved grant and its token (mode 0600)
- `contacts.json`: saved contacts
- `logs/op-mcp.log`: JSON lines log; tokens and keys are redacted
