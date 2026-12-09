# Replace list_contacts with search_contacts

Small change.

## Why

`list_contacts` returns every saved contact. With 100 contacts, "pay Bob 5 euros" dumps all of them into the agent's context just to find one address. The agent should look up "Bob" and get back only what matches.

## Goals

- The agent resolves a name (or address) with a query and gets a short result.
- A broad query can't flood context either.

## Non-goals

- Fuzzy or typo-tolerant matching. The user curates the list; substring is enough.
- Any change to the CLI. `op-mcp contacts list` still shows everything; it's for the user, not the agent.

## Approaches

1. Replace `list_contacts` with `search_contacts({ query })`. Picked.
2. Add `search_contacts` and keep `list_contacts`. Rejected: the agent would still have a way to dump everything, which is what we're trying to stop.
3. Fuzzy matching (edit distance, nicknames). Rejected: more code than a self-maintained list needs.

## Design

- New `searchContacts(contacts, query, limit)` helper in `src/core/contacts.ts` (pure, takes the list). Case-insensitive substring match against `name` and `walletAddress`. Query is trimmed first, and a leading `$` is dropped so a payment pointer matches the stored `https://` address.
- MCP tool `search_contacts` in `src/mcp/server.ts`, input `{ query: z.string() }`. Empty or whitespace-only query returns a `UserError`-style error telling the agent to pass a name.
- Returns at most 10 matches. Result shape: `{ contacts: Contact[], more: boolean }`, or similar; when more than 10 match, the response tells the agent to narrow the query. No matches returns an empty list (not an error).
- `list_contacts` tool is removed. `McpDeps.listContacts` stays as the data source; the server does the filtering.
- Tool description: search saved contacts by name or wallet address before calling `pay`; if several match, ask the user which one.
- Tests: `test/core/contacts.test.ts` for matching (case, name vs address, trim, cap). `test/mcp/server.test.ts` and `test/mcp/stdio.e2e.test.ts` updated for the new tool name, the empty-query error, and the cap.
- README: tool list and intro mention `search_contacts` instead of `list_contacts`.

## Left to the builder

- Exact result shape and wording of the "narrow your query" hint.
