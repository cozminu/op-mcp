# op-mcp

op-mcp is a CLI and MCP server that lets an AI agent send Open Payments payments from your wallet. You approve a spending limit once (a grant, optionally repeating, e.g. 20 per week). The agent can then call `pay` and `search_contacts`, and can't spend beyond that limit.

## Install

```
npm install && npm run build && npm link
```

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

   To stop after a set time, add `--for`. This allows 10 per day for 365 days:

   ```
   op-mcp grant --limit 10 --interval P1D --for P365D
   ```

   If `--for` isn't a whole number of intervals, it's rounded down and the real end date is printed.

   `op-mcp grant --show` prints the saved grant.

4. Add people you want to pay:

   ```
   op-mcp contacts add bob https://wallet.example/bob
   ```

   `op-mcp contacts list` shows them, `op-mcp contacts remove bob` deletes one.

The private key file must stay at the path you gave to `setup`; only the path is stored. If you re-run `setup`, restart the MCP server (or the client app) so it picks up the new config.

## Connect an agent

Claude Desktop, in the MCP servers config:

```json
{
  "mcpServers": {
    "op-mcp": { "command": "op-mcp", "args": ["mcp"] }
  }
}
```

GUI apps like Claude Desktop may not see an nvm-managed PATH, so `op-mcp` might not resolve. Use node with the absolute path instead:

```json
{
  "mcpServers": {
    "op-mcp": { "command": "node", "args": ["/absolute/path/to/op-mcp/dist/cli.js", "mcp"] }
  }
}
```

Claude Code:

```
claude mcp add op-mcp -- op-mcp mcp
```

Tools: `search_contacts` (finds saved contacts by name or wallet address, at most 10 results) and `pay` (wallet address or `$pointer`, plus an amount in your wallet's currency). Network fees come out of that amount, so the recipient can get less than you're debited. `pay` waits up to 20 seconds for the money to reach the recipient, marks the recipient's incoming payment as completed, and returns `status`: `completed`, `failed`, or `processing` (still in flight after 20 seconds; check the wallet before paying again). If the payment fails or is refused, the recipient's incoming payment is closed too, so it doesn't show as pending; anything left over expires after 10 minutes. An amount bigger than the grant's total limit is rejected before anything is sent.

## Files

Everything lives in `~/.op-mcp/` (mode 0700). Set `OP_MCP_HOME` to use another folder.

- `config.json`: wallet address, key id, path to the private key (the key itself is never copied)
- `grant.json`: the approved grant and its token (mode 0600)
- `contacts.json`: saved contacts
- `logs/op-mcp.log`: JSON lines log; tokens and keys are redacted
