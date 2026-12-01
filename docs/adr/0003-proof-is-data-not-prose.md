# Proof is data, not prose

Provenance is carried as structured source references on numbers and
clauses — a data row, a file, user input, a law, a prior agreement, a
template — not as footnotes or explanatory text. A verify report cites
the block or source behind each check, so a PASS is evidence, not a
feeling.

## Considered Options

- Prose provenance: footnotes saying "source: file X" that a reader must
  trust and a machine cannot follow.
- No provenance: verify checks internal consistency only, and a number's
  origin stays in the author's head.

## Consequences

Fase 2 needs a proof store alongside the block model, and every check
needs an evidence field; the benefit is that a wrong total can be traced
to its source instead of merely flagged. This decision is why Fase 2 must
precede Fase 3 and Fase 4: live documents and negotiation without proof
produce confident mistakes.
