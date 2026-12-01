# Verify is the gate, not a report

No document is handed over that fails verification. `dock generate` runs
verify on what it built and exits non-zero on FAIL; the goal loop
iterates generate → verify → fix → verify until PASS or an iteration
limit; a refresh that fails re-verification is reported, never swallowed.

## Considered Options

- Best-effort output: hand over the document with warnings attached and
  let the human notice.
- Verify as an opt-in lint, run only when the user asks for it.

## Consequences

Every new capability must be verifiable to be shippable — "verification
before handover" is a product-wide contract across CLI, REST, MCP, and
the goal loop, not a CLI flag. The cost is that verify must stay fast and
its checks must stay honest: a check that cannot be decided must say so,
not pass by default.
