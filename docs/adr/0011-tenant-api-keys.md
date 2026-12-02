# ADR 0011 — Per-tenant API keys; enforcement turns on with the first key

- Status: accepted
- Date: 2026-12-02
- Deciders: v1.6.0 wave (ticket #17, Fase 7)
- Context: GLOSSARY.md "Tenant", "Tenant Key", "Workspace"; spec story 45–47

## Decision

- One key per tenant, each separately revocable. `lib/tenant.js` owns the
  store (`~/.config/dock-anything/keys.json`, override `DOCK_KEYS_FILE`);
  only SHA-256 hashes are stored, so a key is shown once on creation and
  can never be recovered from the file. `dock keys create|list|revoke`
  manages the store.
- Enforcement rule: enforcement is ON when the store holds at least one
  non-revoked key, OFF when it holds none. Creating the first key turns
  enforcement on. No separate on/off switch, no silent behaviour — the
  rule is stated in `lib/tenant.js` and in the docs.
- Public routes never need a key: `GET /api/v1/health`,
  `GET /api/v1/openapi.json`, and the API index. Everything else needs a
  valid, non-revoked key (`Authorization: Bearer` or `X-API-Key`).
- Every file path resolves inside the calling tenant's workspace — the
  one rule every surface shares (`resolveTenantFile`). A same-name file
  in another tenant's workspace answers 404 (the caller cannot even tell
  it exists there); a traversal answers 400.
- MCP takes its tenant from the environment (`DOCK_TENANT_KEY`, or
  `DOCK_API_KEY`) and refuses to start on an invalid or revoked key —
  fail fast, rather than serving the wrong tenant's files.
- Embed: the editor URL carries `?key=`; `/doc` and `/save` enforce it
  the same way. The editor page is a public app shell; the data flows
  through `/doc` and `/api`, which are enforced.

## Alternatives considered

- A global on/off flag (`DOCK_REQUIRE_API_KEY=1`): rejected — a flag is
  one more thing to forget, and "keys exist but enforcement is off" is a
  silent hole. The store itself is the switch.
- Storing keys in the workspace: rejected — a tenant could read the key
  file. The store lives in the operator's config dir, outside every
  tenant workspace.
- Per-tenant save directories: deferred — `/save` authenticates the key
  but still writes to the shared `server/saved/` directory. Splitting
  saves per tenant is a follow-up, not a v1.6.0 blocker.

## Consequences

- Local development without keys is unchanged (server stays open).
- A revoked key is rejected on REST, embed, and MCP alike; the negative
  tests in `tests/tenant.test.mjs` prove it live, not by assertion.
- Key rotation is explicit: revoke, then create a new key for the tenant.
