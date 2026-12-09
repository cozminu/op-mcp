# Search Contacts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the `list_contacts` MCP tool with `search_contacts({ query })` so the agent only sees matching contacts.

**Architecture:** A pure `searchContacts` helper in `src/core/contacts.ts` does the matching and capping. `src/mcp/server.ts` swaps the tool, still reading the full list through `McpDeps.listContacts` and filtering in the handler. CLI is untouched.

**Tech Stack:** TypeScript, vitest, `@modelcontextprotocol/sdk`, zod.

**Spec:** `docs/superpowers/specs/2026-12-09-search-contacts-design.md`

## Global Constraints

- Case-insensitive substring match on `name` and `walletAddress`, query trimmed first. A leading `$` on the query is dropped so a payment pointer (`$r.example/bob`) matches the stored `https://r.example/bob`.
- At most 10 results. No match returns an empty list, not an error.
- Empty or whitespace-only query: `UserError` (so the tool returns `isError` with the message).
- `list_contacts` tool removed. CLI `op-mcp contacts list` unchanged.
- Follow repo style (vitest `describe`/`it`, `UserError` for user-facing errors).
- No em-dashes anywhere. No `Co-Authored-By` or other Claude attribution in commits.
- Commit messages: plain imperative summary like the repo history.

## Review Focus

- Query with surrounding spaces ("  bob "): must still match. Pinned in Task 1.
- Query is a payment pointer (`$r.example/bob`) while the stored address is `https://r.example/bob`: must match. Pinned in Task 1.
- Exactly 10 matches: `more` must be false. Pinned in Task 1.
- Empty `contacts.json` (or missing file): returns `{ contacts: [] }`, no error. Pinned in Task 2.
- Query "" or "   " from the agent: `isError` with a message telling it to pass a name. Pinned in Task 2.

---

### Task 1: `searchContacts` helper

**Files:**
- Modify: `src/core/contacts.ts`
- Test: `test/core/contacts.test.ts` (new `describe('searchContacts', ...)` block; pure, no temp dir needed)

**Interfaces:**
- Produces: `export const SEARCH_LIMIT = 10` and `export function searchContacts(contacts: Contact[], query: string, limit = SEARCH_LIMIT): { contacts: Contact[]; more: boolean }`. Throws `UserError('Pass a name or wallet address to search for.')` when the trimmed query is empty.

- [ ] **Step 1: Write the failing tests**

```ts
const c = (name: string, walletAddress = `https://r.example/${name.toLowerCase()}`) =>
  ({ name, walletAddress, assetCode: 'EUR' })

it('matches name case-insensitively', () => {
  const r = searchContacts([c('Bob'), c('Alice')], 'BOB')
  expect(r).toEqual({ contacts: [c('Bob')], more: false })
})
it('matches a substring of the name', () => {
  expect(searchContacts([c('Bobby'), c('Alice')], 'bob').contacts.map((x) => x.name)).toEqual(['Bobby'])
})
it('matches the wallet address', () => {
  const r = searchContacts([c('Robert', 'https://r.example/bob'), c('Alice')], 'r.example/bob')
  expect(r.contacts.map((x) => x.name)).toEqual(['Robert'])
})
it('matches a payment pointer against the https address', () => {
  expect(searchContacts([c('Bob')], '$r.example/bob').contacts).toHaveLength(1)
})
it('trims the query', () => {
  expect(searchContacts([c('Bob')], '  bob ').contacts).toHaveLength(1)
})
it('returns empty list on no match', () => {
  expect(searchContacts([c('Bob')], 'zed')).toEqual({ contacts: [], more: false })
})
it('caps results and flags more', () => {
  const many = Array.from({ length: 11 }, (_, i) => c(`Bob${i}`))
  const r = searchContacts(many, 'bob')
  expect(r.contacts).toHaveLength(10)
  expect(r.more).toBe(true)
})
it('exactly at the cap is not more', () => {
  const ten = Array.from({ length: 10 }, (_, i) => c(`Bob${i}`))
  expect(searchContacts(ten, 'bob').more).toBe(false)
})
it.each([[''], ['   '], ['$']])('rejects empty query (%j)', (q) => {
  expect(() => searchContacts([c('Bob')], q)).toThrow(UserError)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run test/core/contacts.test.ts`
Expected: FAIL, `searchContacts` is not exported.

- [ ] **Step 3: Implement `searchContacts` in `src/core/contacts.ts`**

Trim, lowercase, drop one leading `$`; if empty, throw. Filter with `.toLowerCase().includes(q)` on both fields, keep input order, slice to `limit`, `more = matches.length > limit`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run test/core/contacts.test.ts`
Expected: PASS, including the existing store tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/contacts.ts test/core/contacts.test.ts
git commit -m "Add contact search helper"
```

### Task 2: Swap `list_contacts` for `search_contacts`

**Files:**
- Modify: `src/mcp/server.ts` (replace the `list_contacts` registration)
- Modify: `README.md` (line 3 intro and line 74 tool list)
- Test: `test/mcp/server.test.ts`, `test/mcp/stdio.e2e.test.ts`

**Interfaces:**
- Consumes: `searchContacts`, `SEARCH_LIMIT` from Task 1. `McpDeps.listContacts` unchanged.
- Produces: MCP tool `search_contacts`, input `{ query: z.string() }`. Result JSON: `{ contacts: Contact[] }`, plus `note: string` when `more` is true. Note text: `More than 10 contacts match. Ask the user for a more specific name and search again.` (build from `SEARCH_LIMIT`).

- [ ] **Step 1: Update the tests**

In `test/mcp/server.test.ts`:
- `lists tools` expects `['pay', 'search_contacts']`.
- Replace `list_contacts returns JSON` with:

```ts
it('search_contacts returns matches only', async () => {
  const c = await connect({
    listContacts: async () => [
      { name: 'Bob', walletAddress: 'https://r.example/bob', assetCode: 'USD' },
      { name: 'Alice', walletAddress: 'https://r.example/alice', assetCode: 'USD' },
    ],
  })
  const r = await c.callTool({ name: 'search_contacts', arguments: { query: 'bob' } })
  expect(JSON.parse(text(r))).toEqual({
    contacts: [{ name: 'Bob', walletAddress: 'https://r.example/bob', assetCode: 'USD' }],
  })
})
it('search_contacts adds a note when results are capped', async () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ name: `Bob${i}`, walletAddress: `https://r.example/b${i}`, assetCode: 'USD' }))
  const c = await connect({ listContacts: async () => many })
  const body = JSON.parse(text(await c.callTool({ name: 'search_contacts', arguments: { query: 'bob' } })))
  expect(body.contacts).toHaveLength(10)
  expect(body.note).toMatch(/more specific/)
})
it('search_contacts with no contacts returns empty list', async () => {
  const c = await connect({ listContacts: async () => [] })
  const r = await c.callTool({ name: 'search_contacts', arguments: { query: 'bob' } })
  expect(r.isError).toBeFalsy()
  expect(JSON.parse(text(r))).toEqual({ contacts: [] })
})
it('search_contacts rejects a blank query', async () => {
  const c = await connect()
  const r = await c.callTool({ name: 'search_contacts', arguments: { query: '  ' } })
  expect(r.isError).toBe(true)
  expect(text(r)).toMatch(/name or wallet address/)
})
it('search_contacts description says to search before pay', async () => {
  const c = await connect()
  const t = (await c.listTools()).tools.find((x) => x.name === 'search_contacts')!
  expect(t.description).toContain('pay')
  expect(t.description).toMatch(/ask the user/i)
})
```

In `test/mcp/stdio.e2e.test.ts`: expected tools `['pay', 'search_contacts']`; call `search_contacts` with `{ query: 'bob' }` and assert `JSON.parse(lcText).contacts[0].name === 'Bob'`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run test/mcp/server.test.ts`
Expected: FAIL, tool list still has `list_contacts`.

- [ ] **Step 3: Replace the tool in `src/mcp/server.ts`**

Register `search_contacts` with `inputSchema: { query: z.string() }`, handler `run('search_contacts', async () => { const { contacts, more } = searchContacts(await deps.listContacts(), query); return more ? { contacts, note } : { contacts } })`. Description copy:

```
Search the user's saved contacts by name or wallet address (case-insensitive, partial match). Returns at most 10 contacts (name, wallet address, currency). Use this to resolve a person's name to a wallet address before calling pay. If more than one contact matches, ask the user which one they mean.
```

- [ ] **Step 4: Update README**

Line 3: "can then call `pay` and `search_contacts`". Line 74: "Tools: `search_contacts` (finds saved contacts by name or wallet address, at most 10 results) and `pay` (...". Rest of the line unchanged.

- [ ] **Step 5: Run the full suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: no type errors, all tests PASS (the e2e test builds `dist` itself).

- [ ] **Step 6: Commit**

```bash
git add src/mcp/server.ts test/mcp/server.test.ts test/mcp/stdio.e2e.test.ts README.md
git commit -m "Replace list_contacts with search_contacts"
```
