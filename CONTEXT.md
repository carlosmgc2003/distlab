# CONTEXT

Domain model for DistLab. Architecture decisions live in
[docs/architecture.md](docs/architecture.md) and `docs/spec/adr/`; the full domain
glossary is [docs/glossary.md](docs/glossary.md). This file records the seams a
reader needs before changing code, and the vocabulary used when discussing them.

## Runtime model

- **VirtualClock**, **VirtualNetwork**, **MessageBus**, and **Database** are
  distinct concepts, not one "service" concept.
- A runtime **component** is exactly one of: client, internal service, external
  service, infrastructure primitive.
- Determinism is a guarantee, not a style: virtual clock, seeded randomness,
  scheduler-owned ordering. See [ADR-001](docs/spec/adr/001-deterministic-execution.md).

## Recorded history

- **Observation** is the only unit of recorded history. **Execution history** is
  the immutable sequence of them.
- **Record reading** (`apps/web/src/records.ts`) is the one place that decides
  what a stored record is: teaching milestone category, movement, delivery
  attempt, stored changes, payload visibility. It reads only stored fields.
  Presentations keep their own wording; link identity and layout stay in the
  presentation that draws them.
- **Key history** (`apps/web/src/kv-history.ts`, RFC 0003 K1) is what each
  `KeyValueStore` held, who wrote it, and for how long, read from stored `kv.*`
  records at or before a position and from the declared initial entries. A value
  stored in a record's `before` or `after` is read, not inferred; a hidden
  payload is never reconstructed. An entry ends at its stored `expiresAt`, even
  before the `kv.expired` record at the same time. The writer is the sender of
  the request named by the record's `causationId`, or else the store's owner.
- A **key role** describes what a key is for. The first matching exact key or
  prefix declared for the writer’s model and version determines the role of
  each segment. If the sender has no match, the store owner’s role applies
  (for example, a local cache fill). Lenses use it to interpret stored records at the playhead.
- **Key lanes** (`apps/web/src/kv-lanes.ts`, RFC 0003 K2) is the time chart of
  the keyspace built from key history: one row per key, grouped by store and by
  the prefix before the key's first `:`, with a bar per value held and a mark
  per conditional write, failed condition, read, and expiry, each reached or not
  at the position. It is a model; the panel that draws it words it.
- The milestone set lives in
  [docs/learning-timeline.md](docs/learning-timeline.md) and is transcribed in
  `milestoneKinds`. `apps/web/tests/records.test.ts` reads the document and
  fails when the two disagree, so the document wins by construction.
- **The playhead** (`apps/web/src/playhead.ts`, `playhead-steps.ts`,
  `flight-playback.ts`) is the one position over the current run: one teaching
  milestone, or "before the first record" (RFC 0002). The first `Run` or `Step`
  after a load or a reset asks the worker to execute the whole run, once; from
  then on `Run`, `Pause`, `Step`, `Back`, and the keys move the playhead over
  milestones the worker already published. A milestone that travels a link is
  painted as a movement token (`flight.ts`); any other milestone is painted on
  its component. The playhead never advances virtual time, allocates an
  observation, or sends a worker command. Every region reads it (RFC 0002 P5):
  the selected row in Recorded history is the playhead, and ③ Investigate
  reveals the lesson's outcome when the playhead first reaches the end of the
  run (at once with Animation off), and keeps it after `Back`.
- **Review navigation** (`apps/web/src/review-navigation.ts`) is the one place
  that decides where the reader is in Recorded history: the **review position**
  (the stored record under review), the active constraints, and a focus request.
  It is pure — it reads records and link identity, never a DOM node, virtual
  time, or a worker command — and it returns scroll and focus as *requests* for
  the presentation to apply. `TimelineView.tsx` renders what it decides and
  adapts the DOM to it; it decides none of it. A record reached from a row, from
  a related-observation link, or from an evidence link arrives by the same
  transition, so the constraints hiding it are cleared in one place.
- The review position **is** the playhead. A record the reader selects moves the
  playhead to the last milestone at or before it, and a playhead move selects
  that milestone's row through the `follow` transition; a selected record that
  is not a milestone stays selected while the playhead stands on the milestone
  before it. Review navigation never moves the playhead itself: the shell does,
  with no worker command. Rows after the playhead read as **not reached yet**.

## Application composition root

- `apps/web/src/worker/` is the sole runtime composition root. Main-thread
  modules import contracts, the host client, and data-only catalog modules, never
  runtime model factories or mutation ports. `tests/boundaries.test.ts` enforces
  this.
- **Status** is a projection field, never a new command.

## Session overlays

- A **packaged lesson** is one of the exact packaged scenario documents the host
  accepts. A **session overlay** is the student's delta for one packaged lesson:
  fault rules, scheduled faults, and **parameter overrides**. It is applied at
  Load and replayed by Reset, never applied mid-run. See
  [ADR-004](docs/spec/adr/004-session-overlays.md).
- A **lesson overlay policy** is the lesson's data-only allow-list. The worker
  reads it from its own catalog and never from a command.
- Say *parameter*, not *configuration*. `configuration` means
  `RunInputs.configuration`, which an overlay cannot change.
- **Design choices** are the student-facing name for a lesson's parameters
  (#95). In the Experiment drawer (#143), the Design choices section edits
  parameter overrides and the Faults section edits fault entries. Both edit one
  draft overlay, and the drawer's one **Apply and restart** sends all of it in
  one `load`. A parameter's default is the packaged value, and a
  paired lesson's distinguishing switch is a declared parameter.

## Lesson checks

- A commerce lesson's packaged assertions are its **lesson checks**. Each is a
  **business invariant** or a **scenario expectation** (#96); the data-only
  classification is `commerceChecks` beside the documents.
- A business invariant is stated identically in every lesson of a family, so its
  verdict reads HOLDS (PASS) or VIOLATED (FAIL) for any design, including a
  student's design choices. An unsafe lesson's finding is a VIOLATED invariant.
- A scenario expectation confirms that the run reproduced the lesson's setup
  ("Lesson setup reproduced"). It may differ between the lessons of a pair.
- Students never see a bare PASS or FAIL. `apps/web/src/lesson-checks.ts` maps
  stored verdicts only; it never re-evaluates a predicate.

## Lesson revisions

- A **lesson revision** is a packaged lesson's own version counter and the date
  of its last change (`revision`, `updated`). Students read it as "Version 2 ·
  updated Nov 13, 2026" on the lesson's card and under ① Goal.
- It is data about the lesson, kept beside the documents in the data-only
  catalog modules. It is **not** the `@1` of the document's name, which stays the
  lesson's identity, and it never enters a document, a projection, a worker
  command, history, or `runId`.
- Say *revision* in code and *version* in interface text. Do not use *version*
  alone for it in code: `version` already names the document format, a model's
  version, and a catalog's version.
- A lesson gets the next revision and a new date whenever it changes for a
  student. `packages/catalogs/tests/revisions.test.ts` holds a fingerprint of
  each lesson's recorded run, checks, and policy, and fails when one changes
  without a new revision.

## Assessment

- An **assessment** runs one student design against a fixed suite of fault
  scenarios. See [Assessment](docs/spec/assessment.md). Its **definition** is
  data: a **base lesson** (a packaged lesson with no packaged fault), **rows**
  (each one's added faults), and the base lesson's **business invariants** as
  columns.
- Each row is one ordinary `load` of the base document with an overlay of the
  row's faults and the student's design choices, then `run`. No command is added,
  and the matrix shows stored verdicts only: HOLDS, VIOLATED, or INCOMPLETE per
  cell, and PASS when every invariant of a row holds.
- The worker holds only the last row's session. Opening another row's evidence
  loads that row again; equal inputs give the same `runId`.

## Architecture editor

- Students compose catalog models; they never author handlers. See
  [ADR-005](docs/spec/adr/005-architecture-editor.md).
- A **model descriptor** is a catalog model's data-only interface. A **peer** is
  a component a model calls, bound through configuration with a default. Say
  *peer*, not *port*: a port is an injected kernel capability.
- A **slot** is a lesson-owned component whose model the student chooses. A
  **placeholder model** fills an empty slot and answers `NOT_IMPLEMENTED`.
- **Architecture edits** are part of the session overlay and record the
  resulting design, not the gestures. The lesson's **architecture allowance**
  says which edits are allowed. The worker is the only validator; the editor's
  draft **preview** is presentation and is never sent.
- In visible UI text one architecture edit is a **design edit**: the
  Experiment drawer's Architecture section counts "‹n› of ‹max› design edits".
  Do not confuse it with a **design choice**, which is a parameter override.

## Scenario documents

- A **scenario document** is an instructor's JSON file: a `ScenarioDefinition`
  inside an envelope with a **catalog reference**, plain-text presentation, and
  an optional overlay policy. See
  [ADR-006](docs/spec/adr/006-scenario-documents.md).
- The main thread sends the file text unparsed. The worker parses, bounds, and
  validates it, and resolves the catalog from its own registry. Invariants are
  catalog predicates referenced by ID, never code. An imported session's
  overlay policy comes from its validated document, not from a catalog.
- A **starter file** is a packaged lesson saved as a scenario document under a
  `-copy` name. The main thread builds it from data-only modules; opening it is
  an ordinary import.
- Say *imported* for a session from a scenario document and *packaged* for a
  lesson from the catalogs. The **document digest** identifies the file, and
  `runId` identifies the run.
- Student projections are chosen by the session's catalog reference and derived
  from the normalized architecture, so a checkout document with other component
  IDs shows the same facts. The `mvp.checkout@1.0.0` predicates read the
  packaged IDs; a document that renames its components uses `mvp.checkout@1.1.0`,
  whose checks name the components they judge (#148).
- An imported session's checks are the document's assertions. Format version 1
  carries no business invariant/scenario expectation classification, so they are
  not lesson checks: `importedChecks` shows each stored verdict (PASS, FAIL)
  beside the author's plain-text label, under a note that the file's author wrote
  them and DistLab catalog predicates judged them.

## Naming

Import shared types from `@distlab/contracts` or `@distlab/contracts/kernel`.
`docs/spec/` is the source of truth for contract names and shapes. Where a
document and the code disagree, follow the document and record the deviation
rather than editing the code to match silently.
