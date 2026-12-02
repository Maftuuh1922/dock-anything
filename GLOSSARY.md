# DockAnything

DockAnything is a document editor — its own OOXML engine, a Word-style
browser editor, a CLI, a REST API, an MCP server, an AI chat, and an
embeddable SDK — with zero runtime dependencies. This glossary is the
single shared vocabulary for the v1.6.0 wave (Fase 1–7); every later
ticket uses these words in titles, tests, and issue text.

## Language

### The document

**Document**:
A **Document** is a block model — an ordered list of **Block**s plus page
and numbering settings — that renders to DOCX, HTML, or Markdown.
Not: the `.docx` file, which is one serialized render of the document.
_Avoid_: file, page

**Spec**:
A **Spec** is the JSON description of a **Document**: a title plus an
ordered list of **Block**s (`{title, blocks}`), accepted by
`dock generate` and `dock_generate`.
Not: the v1.6.0 roadmap spec (`specs/v1.6.0-roadmap.md`) — that is a plan
for the wave, not a JSON document description.
_Avoid_: spec document, roadmap spec (for the wave plan, say "roadmap spec")

**Block**:
A **Block** is one unit of content in a **Document** — a title, subtitle,
heading, paragraph, list item, table, page break, or spacer — carrying an
id once built. A **Spec** lists blocks by type; building it normalises
them into model blocks — paragraphs and tables — so a list becomes one
paragraph per item and a page break becomes a paragraph marked as a break.
Not: a Word paragraph (one kind of block), nor a raw OOXML element.
_Avoid_: paragraph (as the general word), OOXML element

**Image**:
An **Image** is model content carried by a **Run** — an embedded picture
(its bytes in `word/media/`, referenced by relationship) or a linked
picture (an external target). An **Image** has a name, alt text, and a size
in EMU; its bytes live in the package, not in the **Block** text. The same
image renders in DOCX, HTML, Markdown, and the editor from the one model.
Not: a drawing element or raw XML — those are the serialized form.
_Avoid_: drawing

**Render**:
One format-specific output of a **Document**'s block model: DOCX, HTML,
or Markdown (PDF via an external renderer). Renders are views of the same
model, never separate copies of the document.
Not: a second document that can drift from the original.
_Avoid_: export (export is the command; a render is the output)

**Import**:
One supported file in, one clean verified **Document** out. An **Import**
accepts PDF, DOCX, ODT, RTF, DOC, TXT, MD, CSV, or HTML and produces a
single `.docx`: text formats are parsed by the engine, DOCX passes
through byte-identical, and PDF/ODT/RTF/DOC go through an external
converter (LibreOffice headless) into DOCX first. The result keeps the
source structure — headings, paragraphs, lists, tables — and is written
only when **Verification** passes; a failing import writes nothing. A PDF
carries no structure, so a PDF import keeps the text (in reading order),
not the headings or the page layout.
Not: a render in reverse (a render never re-reads a file), nor an open
(open loads an existing `.docx` straight into the editor).
_Avoid_: convert (convert is the older text-only command; import is the universal one)

**Header**:
A **Header** is model content that Word repeats at the top of every page:
one or more **Block**s stored in a header part (`word/headerN.xml`),
named by a `headerReference` in the section properties. A **Header** has a
type — `default`, `first` (first page), or `even` (even pages) — and a
letterhead or a running title lives here. Editing a **Header** rewrites
its part; an untouched **Header** keeps its exact original bytes.
Not: the page margin named `header` in `pgMar` (that is a distance), nor a
table header row.
_Avoid_: kop (in code and tests, say header)

**Footer**:
A **Footer** is model content that Word repeats at the bottom of every
page: one or more **Block**s stored in a footer part (`word/footerN.xml`),
named by a `footerReference` in the section properties. A **Footer** has
a type — `default`, `first`, or `even` — and page numbers live here as a
real `PAGE` field: Word recomputes the number per page on open, and the
model carries the field plus its cached result.
Not: the page margin named `footer` in `pgMar` (that is a distance).
_Avoid_: catatan kaki bawah (say footer; a footnote is not a footer)

**Footnote**:
A **Footnote** is model content anchored to a run in the body: a marker
run carries the footnote's id, and the note itself is one or more
**Block**s in `word/footnotes.xml`. Footnotes are numbered by first
reference in body order; ids 0 and 1 are Word's separator footnotes and
are kept verbatim, never modeled.
Not: a **Proof** citation (proof is data attached to the document, a
footnote is text the reader sees) and not a **Footer**.
_Avoid_: proofErr, footnote (as a verb for proof — say cite)

**Table of Contents**:
A **Table of Contents** is derived model content: a Word field
(`TOC \o "1-3" \h \z \u`) inside a content control, holding one entry
paragraph per heading (style `TOC1`–`TOC9`), each entry a hyperlink to
the heading's `_Toc` bookmark plus a tab and a `PAGEREF` field. The
entries reflect the document's headings only after an explicit update
(`dock toc update`, `dock_toc_update`, `ops.updateToc`) — like Word,
which also updates a table of contents on demand, not on every keystroke.
Page numbers in the entries are cached values; Word recomputes them on
open.
Not: a hand-typed list of headings — a table of contents is generated
from the headings and re-generated when they change.
_Avoid_: daftar isi (in code and tests, say table of contents or TOC)

**Comment**:
A **Comment** is model content anchored to a range in the body: a
`commentRangeStart`/`commentRangeEnd` pair marks the range, a marker run
carries the comment's id, and the discussion itself is one or more
**Block**s in `word/comments.xml`, with an author and a date. Comments
are numbered by first reference in body order and are preserved and
visible in every render.
Not: a **Finding** (a finding is a review verdict on a block; a comment
is discussion) and not an XML comment (`<!-- ... -->`, which is markup).
_Avoid_: finding

### Verification and proof

**Verify**:
**Verify** is the check that decides whether a **Document** passes or
fails: it runs a set of **Check**s (package parses, has content, no empty
table cells, no unresolved placeholders, page size resolves) and reports
PASS only when every check passes.
Not: a spellcheck, a style review, or a guarantee the content is true —
verify checks the document against its own rules, not against the world.
_Avoid_: validate (in the generic sense), proof (verify is the act; proof
is the evidence it cites)

**Check**:
One named pass/fail assertion inside **Verify**, reported with its name
and a short detail (e.g. `no empty table cells — 0 kosong`). A **Check**
names what was tested; from Fase 2 it also cites the **Evidence** behind
its verdict.
Not: a test — checks run on documents, tests run on code.
_Avoid_: test

**Proof**:
**Proof** is the chain that lets a **Document** show its work: every
number points at its **Source** and every clause at its reference, so a
**Verify** verdict can be traced to the **Block** or source behind it.
Not: a feeling of correctness, a prose footnote, or Word's `w:proofErr`
spelling marker — proof is data attached to the document, not text
inside it.
_Avoid_: proofErr, footnote

**Evidence**:
The **Block**(s) or **Source**(s) a **Check** cites in support of its
verdict — the concrete thing a reader opens to confirm a PASS or to
locate a FAIL.
Not: the detail line on a check — a detail describes the result, evidence
is what backs it.
_Avoid_: detail

**Source**:
The origin a number or clause in a **Document** points at: a data row, a
file, user input, a law, a prior agreement, or a template. A **Source** is
what makes a **Proof** checkable.
Not: a citation in the text — a citation is words, a source is the thing
itself.
_Avoid_: citation

**Placeholder**:
An explicitly unfinished field in a **Document**, written as `___`
(three or more underscores), that **Verify** flags as unresolved and a
**Goal** report must name rather than guess.
Not: an empty table cell (a different check) or a default value.
_Avoid_: blank, TODO

### Goals

**Goal**:
A **Goal** is the user's stated intent for a **Document** in plain
language ("buatkan faktur untuk PT Senja, jatuh tempo 14 hari"), given as
a `goal` to `dock goal`, `dock_generate`, or the REST API. DockAnything
runs a generate → verify → fix → verify loop until the document passes or
an iteration limit is hit, then reports remaining **Placeholder**s and
human decisions — it never hides a guess.
Not: a chat prompt (a prompt is a message; a goal is an instruction to
produce a verified document), nor a **Spec** (a goal is intent; a spec is
the resulting document description).
_Avoid_: prompt

### Live data

**Binding**:
A **Binding** maps one **Block** (a table cell or a paragraph) to a data
**Source** — a JSON/CSV file, a URL, or command output — so the block's
content follows its source. **Binding**s are stored with the
**Document**/project, not in a side channel.
Not: the project↔docx link in `lib/session.js` ("project is missing its
docx binding") — that link is a project association, not a **Binding**.
_Avoid_: link (for the data mapping, say binding; for the project↔docx
link, say project association)

**Bind**:
The action of creating a **Binding**: `dock bind` attaches a **Block** to
a data **Source**.
_Avoid_: link, attach (as the canonical verb, use bind)

**Refresh**:
The action of re-resolving every **Binding** of a **Document** from its
sources, rewriting the model, and re-running **Verify** — `dock refresh`.
A refresh that fails verification is reported with the failing
**Check**s, never silently swallowed.
_Avoid_: reload, sync

### Memory

**Index**:
The **Index** is the local store of facts extracted from every
**Document** — content, parties, dates, clauses, verify results, past
problems — rebuilt by `dock index`. Precedent warnings and
cross-document audit are queries over the **Index**, never scans of raw
files at query time.
Not: a search engine — search is what you do, the index is what you
search.
_Avoid_: search

**Precedent**:
A **Precedent** is a past outcome recorded in the **Index** that warns the
present: a clause or document shape that previously failed verification
or went wrong, offered together with the clause that previously passed. A
**Precedent** warns; it never decides — the human still approves.
Not: undo history — history is the session's snapshot stack, precedent is
organisational memory.
_Avoid_: history

### Negotiation and review

**Negotiation Bounds**:
The explicit human-set limits a negotiation must stay inside ("price must
not go below X, deadline must not exceed Y"), validated before any agent
turn runs. Without bounds, negotiation refuses to start.
Not: a suggestion — bounds are hard limits, and an unbounded negotiation
never runs.
_Avoid_: constraints (as the canonical term, use bounds), policy (bounds
are the human input; policy is the wider Fase 4 mechanism)

**Finding**:
One review result from the editorial board (or a negotiation turn): a
**Block** + a reason + **Evidence**. A **Finding** is actionable and
checkable by construction — a finding without its block and evidence is
not a finding.
Not: a comment — a comment is discussion, a finding is a verdict on a
block.
_Avoid_: comment

**Review**:
**Review** is the human act of approving a final diff: `dock review
accept|reject` applies or discards tracked changes, and negotiation ends
with the human approving the final diff through the same seam. Agents
propose and prove; only a human reviews.
Not: an agent's approval — no document is agreed without the human's
review.
_Avoid_: approve (as the verb for the seam, use review; approval is the
outcome)

### AI

**Provider**:
A **Provider** is one AI backend Dock talks to — a preset (`openai`,
`hermes`, `opencode`, `custom`, `claude`) with a base URL, a model,
whether it needs a key, whether it speaks JSON mode, and its wire
shape (`api`: `openai` for chat completions, `anthropic` for Claude's
Messages API). Resolution order per field: `DOCK_AI_PROVIDER` pins
the env set (when set, the env vars win); otherwise this provider's
stored settings (config file) win over the env vars, and env vars are
the fallback for providers with nothing saved; preset default last. Each provider keeps its own base URL, model and
key, so switching provider never loses another provider's setup.
Not: the MCP server, nor the local offline mode (which is not a provider).
_Avoid_: model (one setting of a provider, not the provider itself), LLM

**AI brain**:
The **AI brain** is the provider currently doing the thinking — the
active provider in AI settings. Switching brains is one click on a
provider card in Settings → AI: Dock probes the provider first and
switches only when the probe passes — a failed probe leaves the old
brain active. (`POST /api/v1/settings/ai` with `{provider}` only
still switches without probing, for the CLI and API.) A brain set up
once connects with no retyping — its key is stored per provider —
except the first time a provider still needs its key, when the card
asks for it once and pressing Enter connects automatically.
"Connected: <name>" is what the card reports when the probe passes
and the brain switches; "Server unreachable" is the card's status
when the probe finds no server at all.
Not: the model (one setting of a brain), nor local mode (no brain at all).
_Avoid_: engine (that is Dock's own OOXML engine, not the AI)

**AI settings**:
**AI settings** are the saved provider choice — provider, base URL,
model, API key — kept in `~/.config/dock-anything/config.json` (mode
`0600`), edited in Settings → AI in the editor, with `dock ai`, or over
`POST /api/v1/settings/ai`. Settings are stored per provider, and the
editor shows one card per provider: clicking a card connects that
provider by itself — probe first, switch only when the probe passes.
The key is never returned, logged, or stored
in the browser; the public view reports only `hasKey` (per provider).
Not: the environment variables (they override the saved settings, they
are not the settings themselves).
_Avoid_: config (too broad — say AI settings for the provider choice)

**Test connection**:
A **Test connection** is a real probe of the configured provider —
`GET {baseUrl}/models` — reporting ok + the model list, or the failure
reason. It never claims success without asking the provider. For
Claude the probe authenticates with `x-api-key` + `anthropic-version`,
never a Bearer token. A probe that cannot reach the server at all
reports `unreachable` with a plain-language reason ("cannot reach …
— is the server running?"), so the editor can show the provider's run
command next to the error.
Not: the chat capability probe (`GET /api/v1/chat`), which only reports
the current mode and model without contacting the provider.
_Avoid_: health check (that is the server's own `/health`)

### Embedding and tenancy

**Embed**:
An **Embed** is the one-line packaging of the editor for someone else's
page or SaaS: a CDN bundle (`dist/dock-anything.embed.js`), a
`<dock-anything-editor>` web component, or an iframe mode — all serving
the same editor, never a second editor. `dock embed` generates the
snippet plus its URL/token.
Not: a fork of the editor, nor the landing-page demo that embeds the
editor for display.
_Avoid_: iframe (one mode of embed, not the term itself), plugin

**Tenant**:
A **Tenant** is one customer of a SaaS embedding DockAnything, identified
by its own API key and confined to its own workspace. Since ticket #17
(Fase 7) tenants are real: `lib/tenant.js` issues one key per tenant,
each separately revocable, and a tenant key must never read another
tenant's workspace — enforced on REST, embed, and MCP alike.
Not: a login or a user account — a tenant is a customer organisation.
_Avoid_: user, account

**Tenant Key**:
One API key issued to one **Tenant**, separately revocable, that confines
every call — embed, REST, and MCP alike — to that tenant's workspace.
Not: a shared server key — a tenant key always belongs to one tenant.
_Avoid_: API key (unqualified; always say whose key it is)

**Workspace**:
The directory a DockAnything process is allowed to touch: every file path
is resolved inside it, and a path escaping it is rejected. With **Tenant**s
(ticket #17), each tenant gets its own workspace; without keys there is
still one **Workspace** per process (`DOCK_WORKSPACE`, default: the current
directory).
Not: any folder on disk — a workspace is the confinement boundary.
_Avoid_: folder, directory (as the domain term, use workspace)

### Working state

**Session**:
A **Session** is the working state of a **Project**: its undo/redo
history of snapshots, operated on by `dock session
status|undo|redo|history`. A **Session** is not stored on its own — the
**Project** file holds it.
Not: a login session, nor a chat conversation.
_Avoid_: project (the project is the stored file; the session is the
working history)

**Project**:
A **Project** is the stored file (`<name>.dock.json`) that binds one
`.docx` to its snapshot history, created by `dock project new` or
`dock document open`. The **Project** is the durable record; the
**Session** is the working history it holds.
Not: a **Binding** — the project↔docx link is a project association.
_Avoid_: session (see above)

## Gaps — terms the owning ticket defines

These terms are named by the v1.6.0 spec but their exact shape is still
open; the owning Fase ticket settles them. Nothing here is a definition —
it is a pointer to who defines it.

- Whether `goal` travels as a field inside the block **Spec** or as a
  separate parameter — Fase 1 (ROADMAP.md says field; the v1.6.0 spec
  says parameter). **Settled in Fase 1 (ticket #3): both.** `goal` is a
  field inside the block **Spec** (`{goal, title, blocks}`) — the
  document's own description, so the intent that produced it is recorded
  with it and preserved by `BLOCKS.build` as `doc.goal` — **and** a
  parameter at the call site (`dock goal "<tujuan>"`, `runGoal({goal})`
  in `lib/goal.js`). Renders ignore it: a goal is metadata about
  intent, not content (ADR 0001).
- The wire shape of a **Binding** (which fields, how a **Source** is
  addressed) — Fase 3. **Settled in Fase 3 (ticket #7):** a binding is
  `{ blockId, target, source, boundAt, lastValue }` stored as
  `dock/bindings.json` inside the `.docx` (see `lib/bindings.js` and
  `docs/adr/0006-bindings-ride-with-the-document.md`); a source is
  `{ kind: "json"|"csv"|"url"|"command", ref, path? | row?, column? }`
  — a JSON dot path, a CSV data row + header name (or column index), a
  URL, or a command whose stdout is read raw (or as JSON when `path` is
  given). The target is a locator (index + style/header + text
  fingerprint), not just the block id, because ids are not persisted in
  the `.docx`.
- The **Evidence** citation format in verify output — Fase 2, settled by
  ticket #5: every check carries
  `evidence: { blocks: [<block id>, …], sources: [<source ref>, …] }`,
  and a check that cannot run reports `applicable: false` with the reason
  in its detail (see `lib/verify.js`).
- The **Index** store schema and query language — Fase 5. **Settled in
  Fase 5 (ticket #11) for the schema:** one JSON file
  (`.dock-index.json`, `lib/index.js`, ADR 0005) — one entry per `.docx`
  with content, parties, dates, clauses, references, the full verify
  result, and past problems; re-indexing is incremental by SHA-256.
  **Settled in Fase 5 (ticket #12) for the query language:**
  `dock precedent <file.docx>` warns a new document from past problems
  and `dock audit [--party X] [--kind K] [--past-due] [--before DATE]
  [--problem CHECK]` answers cross-document questions, both reading only
  the store (`lib/precedent.js`, ADR 0007). A precedent matches when the
  past document shares a clause number with the new one, the problem is
  tied to that clause, and kind or party is shared; a warning suggests
  the same clause number from a document whose verify passed.
- The negotiation policy language (how bounds are expressed beyond the
  two examples in this glossary) — Fase 4. **Settled in Fase 4 (ticket
  #9):** bounds are a JSON object `{ranges, immutable?, maxRounds?}`.
  `ranges` maps each negotiable term (`price` in Rp, `deadlineDays`,
  `durationMonths`, `penaltyPercent`) to `{min, max}` hard limits — a
  term the two drafts share but bounds do not cover refuses the run,
  so no negotiation ever runs unbounded. `immutable` lists clause text
  that must survive verbatim in both drafts. `maxRounds` caps the
  exchange (default 6, max 20). Agents exchange term-value proposals
  turn by turn; every proposal is validated against the bounds before
  it is applied, and the final diff is tracked changes the human
  approves through `dock review` (see `lib/negotiate.js`).
- The editorial board's reviewers and their local rules — Fase 4.
  **Settled in Fase 4 (ticket #10):** four reviewers
  (`drafter`, `fact`, `legal`, `style`) review one document through
  `dock board` / `dock_board` (see `lib/board.js`). Each **Finding**
  is `{role, check, block, reason, evidence: {blocks, sources},
  severity, source, suggestion, fix}` — the proof-chain shape, with
  the block's text carried alongside its id because block ids are
  per-parse handles. Local rules are deterministic (drafter: title /
  placeholders / heading levels / long paragraphs; fact: the verify
  cross-consistency failures plus table numbers with no recorded
  source; legal: clause gaps and missing governing-law / dispute /
  signature clauses in contracts; style: double spaces / repeated
  words / trailing whitespace / terminal punctuation / mixed date
  formats). Only safe mechanical fixes become tracked changes, each
  with its role's author (`dock-board-<role>`); drafter and legal
  never rewrite. A fix that introduces a new verify failure is
  reverted, and the board report carries verify before/after. With a
  provider configured, each role additionally asks the provider for
  findings (quote + reason + suggestion); a quote must match exactly
  one block or it is discarded, and a provider failure falls back to
  the local rules for that role.
- **Tenant Key** format, issuance, and rotation — Fase 7.
- **Header**, **Footer**, **Footnote**, **Table of Contents**, **Comment**
  — settled in Fase 6 (ticket #14): all five are model content (see the
  definitions above), with round-trip fidelity arbitrated by
  `tests/fidelity.test.mjs` and the behaviour suite in
  `tests/ooxml-parts.test.mjs`.
