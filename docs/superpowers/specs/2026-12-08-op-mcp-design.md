# op-mcp design

Date: 2026-12-08

## Intent

Let an AI agent pay people on the user's behalf, but only within a spending limit the user
approved once, up front, in their wallet's own consent screen. It's also a demo, so setup has to
be quick and the flow has to be easy to show.

Two pieces in one tool:

- A CLI the user runs to set up their wallet identity, get an Open Payments outgoing payment
  grant (interactive consent in the browser), and manage contacts.
- An MCP server the agent talks to, with two tools: `pay(wallet_address, amount)` and
  `list_contacts`. It spends against the saved grant.

## Goals

- `op-mcp grant` gets an outgoing payment grant with a debit limit through browser consent and
  saves it to disk.
- The MCP server can make payments to any Open Payments wallet address within that grant.
- The agent can resolve "pay Alice" by reading contacts the user curated through the CLI.
- Every grant and payment event is logged to a file the user can read afterwards to see what the
  agent did.

## Non-goals

- Production hardening (key storage in an OS keychain, multi-user, HA).
- An `add_contact` MCP tool. The user controls the contact list; the agent only reads it.
- Re-granting from the MCP side. When the grant is exhausted or expired, `pay` fails with a clear
  message telling the user to run `op-mcp grant` again.
- A polling fallback for consent. Callback only.
- Multiple wallets or multiple concurrent grants.
- An app-side spending limit. The auth server enforces the grant limit.
- Publishing to npm (can come later).

## Anti-goals (would be a failure even if it works)

- The agent can spend beyond what the user approved.
- The private key or an access token ends up in logs, MCP tool output, or stdout.
- The MCP server writes anything to stdout other than MCP protocol messages (breaks stdio
  transport).

## Constraints

- Node + TypeScript.
- `commander` for the CLI, `@modelcontextprotocol/sdk` for the MCP server.
- `@interledger/open-payments` (7.4.x at time of writing) for all Open Payments calls.
- Grant saved as a JSON file under the user's home folder; logs in the same folder.
- Default target is the Interledger test network (test wallet), but nothing in the code is
  testnet-specific.

## Approaches considered

- **A. One binary with subcommands (picked).** `op-mcp setup | grant | contacts | mcp`, sharing a
  core module. One install, one config, simplest to demo.
- B. Two binaries in one package (`op-mcp` and `op-mcp-server`). Slightly tidier MCP config, but
  two entry points for no real gain.
- C. Separate packages in a monorepo. Overkill.

Consent completion:

- **Localhost callback via `interact.finish` (picked by the user).** CLI finishes the moment the
  browser redirects back.
- Polling the continue endpoint without `interact_ref`. Simpler, works over SSH, but the user
  chose the callback flow.

## Decided by the user

- One binary, subcommands (approach A).
- Consent uses the redirect/callback flow, not polling.
- Contacts live in a JSON file managed through CLI commands (`contacts add|list|remove`); the
  agent can only list them.
- Spending limit comes from the Open Payments grant only.

## Design

### Home folder

`~/.op-mcp/` (overridable with `OP_MCP_HOME`, mainly for tests). Created with mode 0700.

```
~/.op-mcp/
  config.json     # wallet address, key id, private key path
  grant.json      # saved outgoing payment grant (mode 0600, holds an access token)
  contacts.json   # [{ name, walletAddress }]
  logs/op-mcp.log # JSON lines
```

### Client identity

`op-mcp setup --wallet <url> --key-id <id> --private-key <path>` writes `config.json`. These are
the developer key values from the test wallet. The configured wallet address is both the client
identity (its `jwks.json` holds the public key) and the sending wallet. `setup` validates by
fetching the wallet address and creating an authenticated client. The private key stays in the
file the user points to; config stores the path, never the key.

Payment pointers (`$ilp.interledger-test.dev/alice`) are accepted anywhere a wallet address is,
and normalized to `https://...`.

### `op-mcp grant`

```
op-mcp grant --limit 50 [--interval P1W]
```

1. Load config, fetch the sending wallet address (gives `authServer`, `assetCode`, `assetScale`).
2. Convert `--limit` (decimal in the wallet's currency) to an integer string using `assetScale`.
   Reject values with more decimals than the scale allows.
3. Start an HTTP server on `127.0.0.1` on a free port. Generate a random nonce. The redirect URI
   uses `127.0.0.1` too, not `localhost`, so it always hits the listening socket (my call).
4. Request the grant:
   - access: `outgoing-payment`, actions `create`, `read`, `list`, `identifier` = sending wallet,
     `limits.debitAmount` = the limit, `limits.interval` = `R/<now ISO>/<interval>` if
     `--interval` is given.
   - `interact.start: ["redirect"]`, `interact.finish: { method: "redirect", uri:
     "http://127.0.0.1:<port>/callback", nonce }`.
5. Print the consent URL and try to open it in the default browser (`open` / `xdg-open` /
   `start`). Printing is enough if opening fails.
6. On `/callback`, verify the `hash` query param (SHA-256, base64, over
   `clientNonce\ninteractNonce\ninteract_ref\nauthServerUrl`), show a "you can close this tab"
   page, then call `grant.continue` with the `interact_ref`.
   If the user rejects, the callback arrives with `result=grant_rejected`; report it and exit
   non-zero.
7. Give up after a timeout (default 5 minutes, `--timeout`).
8. Write `grant.json`: access token value, manage URL, `expiresAt` (from `expires_in`), continue
   URI and token, the limit and interval as granted, the wallet address, created time.
9. If an old grant exists, replace it and try to cancel the old one (`grant.cancel`), logging but
   ignoring failure.

`op-mcp grant --show` prints the saved grant's limits and expiry without the token. (My call:
handy for a demo, cheap.)

### `op-mcp contacts`

- `contacts add <name> <walletAddress>`: normalizes the address, fetches it to make sure it's a
  real wallet, stores `{ name, walletAddress, assetCode }`. Names are unique, case-insensitive.
- `contacts list`: table output.
- `contacts remove <name>`.

### `op-mcp mcp`

Starts an MCP server over stdio. Nothing goes to stdout except protocol messages; all diagnostics
go to the log file (and stderr only for fatal startup errors).

Tools:

- `list_contacts()` returns `[{ name, walletAddress, assetCode }]`.
- `pay(wallet_address: string, amount: string)`.
  - `amount` is a decimal string in the sending wallet's currency, e.g. `"2.50"`. It's the debit
    amount; the recipient gets whatever that buys after conversion and fees.
  - Tool description tells the agent to use `list_contacts` to resolve names first, and that the
    amount is in the sender's currency (include the code in the description at startup if config
    is loaded).

Pay flow:

1. Load config and grant. No grant: fail with "run `op-mcp grant` first".
2. Fetch sending wallet and receiving wallet addresses.
3. Non-interactive grant on the receiver's auth server for `incoming-payment` (`create`, `read`).
   Create an incoming payment on the receiver's resource server with no `incomingAmount`.
4. Non-interactive grant on the sender's auth server for `quote` (`create`, `read`). Create a
   quote with `debitAmount` = amount, receiver = the incoming payment URL.
5. Create the outgoing payment with the saved grant's access token and the quote id.
6. Return: outgoing payment id, debit amount, receive amount (with asset codes), state, and
   remaining grant info if the response includes it.

Token handling: before step 5, rotate the token if `expiresAt` has passed or is within 30s.
If the outgoing payment call returns 401, rotate once and retry. Rotation uses `token.rotate`
with the manage URL and writes the new token back to `grant.json` atomically (temp file + rename).
Before writing, it re-reads `grant.json`; if the manage URL changed (the user ran `op-mcp grant`
while the server was up), it drops its rotated token and uses the new grant instead (my call).

No automatic retry on network errors or timeouts once the outgoing payment request has been sent.
A timeout comes back as an error saying the payment state is unknown, so the agent doesn't blindly
pay twice. Retrying is limited to the single 401-rotate-retry above (my call).

Errors come back as MCP tool errors with a short human message (grant exhausted, grant
expired/revoked, recipient wallet not found, invalid amount). Nothing secret in the message.

### Logging

pino, writing JSON lines to `~/.op-mcp/logs/op-mcp.log` (my call). Logged events:
`setup`, `grant.requested`, `grant.approved`, `grant.rejected`, `grant.cancelled`,
`token.rotated`, `contacts.changed`, `pay.started`, `pay.succeeded`, `pay.failed` (with
recipient, amount, ids, error code). Access tokens, nonces, interact refs, and key material are
never logged. The Open Payments client is passed a child of the same logger at `warn` level,
with pino `redact` covering authorization headers and token fields, so SDK debug output can't leak
tokens (my call).

### Project shape

ESM TypeScript, Node 20+, npm. Built with `tsc` to `dist/`, `bin: { "op-mcp": "dist/cli.js" }`.
Rough layout (builder's call on details):

```
src/
  cli.ts              # commander entry
  commands/           # setup, grant, contacts, mcp
  core/
    paths.ts          # home folder resolution
    config.ts
    grant-store.ts    # read/write/rotate
    contacts.ts
    amount.ts         # decimal <-> integer with assetScale
    wallet.ts         # payment pointer normalization, fetch
    pay.ts            # the pay flow
    consent-server.ts # localhost callback + hash check
    log.ts
  mcp/server.ts
```

README covers: creating a test wallet and developer key, `setup`, `grant`, adding contacts, and
the Claude Desktop / Claude Code MCP config snippet.

## Left to the builder

- Test framework and how much to mock the Open Payments client (pure parts like amount conversion,
  pointer normalization, hash verification, and grant store rotation should have unit tests).
- Exact CLI output formatting.
- Exact file layout inside `src/`.
- Whether to use `zod` for file schemas (the MCP SDK already pulls it in for tool schemas).
