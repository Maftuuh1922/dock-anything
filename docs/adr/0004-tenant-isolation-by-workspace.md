# Tenant isolation by per-tenant workspace

Each tenant gets its own API key and its own workspace, and the existing
workspace-confinement rule (paths stay inside the workspace) is enforced
per tenant on every surface — embed, REST, and MCP alike. A tenant key
must never read another tenant's workspace; this is tested with a
negative test, not just asserted.

## Considered Options

- One shared workspace with per-file ACLs deciding who may read what.
- A central auth service issuing scoped tokens per request.
- A single API key with a tenant parameter on every call.

## Consequences

Isolation is a property of the existing confinement mechanism, not a new
auth layer — but it means the single-workspace assumption in
`DOCK_WORKSPACE` (one workspace per process) has to become per-tenant,
and every surface must resolve "which tenant" before "which file".
