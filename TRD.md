# Technical Requirements Document — Time-Off Microservice

**Status:** Proposed · **Author:** ExampleHR Platform Eng · **Last updated:** 2026-06-22

---

## 1. Context & Problem Statement

ExampleHR is the employee-facing interface for requesting time off. The **HCM**
(Human Capital Management — Workday, SAP, etc.) remains the **Source of Truth**
for leave balances. Balances must stay consistent across the two systems, which
is hard because:

1. **HCM changes independently of ExampleHR.** Work-anniversary bonuses,
   start-of-year refreshes and HR adjustments can alter a balance without any
   ExampleHR action.
2. **HCM exposes both a realtime API** (read/write a single balance for an
   `employeeId` × `locationId`) **and a batch endpoint** (the full corpus of
   balances with dimensions).
3. **HCM's error reporting is not guaranteed.** It *should* reject filing leave
   against invalid dimensions or insufficient balance, but we cannot rely on it.
   The service must be **defensive**.

Balances are scoped **per-employee, per-location**.

### Personas
- **Employee** — wants an accurate balance and instant feedback when requesting.
- **Manager** — approves requests trusting the data is valid.

---

## 2. Goals & Non-Goals

### Goals
- Manage the full lifecycle of a time-off request (create → approve/reject →
  cancel) with **balance integrity** at every step.
- Keep the local balance projection consistent with HCM via **realtime** and
  **batch** synchronization.
- Detect and surface discrepancies (anniversary credits, drift, over-commitment,
  HCM enforcement failures) instead of silently trusting HCM.
- Provide a clean REST API and a robust, regression-proof test suite.

### Non-Goals (this iteration)
- Authn/Authz, multi-tenancy, and PII handling (assumed handled upstream).
- Business-day / holiday-calendar aware duration (we count inclusive calendar
  days). Half-day / hourly leave.
- A real message bus; batch sync is modelled as HTTP push/pull.
- Horizontal scale-out of the writer (SQLite is single-writer — see §11).

---

## 3. Requirements

### Functional
| # | Requirement |
|---|-------------|
| F1 | Create a time-off request for `(employeeId, locationId, startDate, endDate)`. |
| F2 | Validate dimensions and available balance before accepting a request. |
| F3 | Reserve ("hold") balance for a PENDING request so the employee gets instant, accurate feedback. |
| F4 | Approve a request → commit the deduction to HCM. |
| F5 | Reject a pending request → release the hold (no HCM mutation). |
| F6 | Cancel a request → release hold (pending) or credit HCM back (approved). |
| F7 | Read the current available balance for a dimension set. |
| F8 | Realtime-sync one balance from HCM. |
| F9 | Batch-reconcile the corpus, pushed by HCM or pulled by us. |
| F10 | Expose a reconciliation audit trail of detected discrepancies. |

### Non-Functional
| # | Requirement |
|---|-------------|
| N1 | **Correctness** — no double-spend, no lost holds, no negative available balance from our own actions. |
| N2 | **Defensiveness** — tolerate HCM being down or failing to reject invalid operations. |
| N3 | **Idempotency** — safe retries on create and on HCM mutations. |
| N4 | **Concurrency-safe** — simultaneous operations on one balance never corrupt it. |
| N5 | **Observability** — every discrepancy is recorded and queryable. |
| N6 | **Testability** — deterministic tests incl. a controllable mock HCM. |

---

## 4. Core Design — The Balance Integrity Model

The central decision. A leave balance is split into two numbers per
`(employeeId, locationId)`:

```
availableDays = hcmBalanceDays − pendingHoldDays
```

- **`hcmBalanceDays`** — a **cache of HCM's authoritative number**. It is only
  ever changed by (a) committing an approved deduction/credit, or (b) a sync
  from HCM.
- **`pendingHoldDays`** — days reserved locally by PENDING requests that have
  **not yet** been committed to HCM.

### Why this split is the right model
This cleanly separates "what HCM believes" from "what ExampleHR has in flight",
and it makes the hardest requirement — **independent HCM changes** — fall out for
free:

- A **work-anniversary bonus** is just HCM's number going up. A sync overwrites
  `hcmBalanceDays`; `availableDays` rises automatically while in-flight holds are
  untouched. No diffing, no merge logic.
- An **approval** deducts in HCM *and* releases the hold by the same amount, so
  `availableDays` is unchanged at commit time — exactly right, the days were
  already reserved.
- **Reconciliation = overwrite + classify.** All HCM truth (realtime or batch)
  funnels through one method, `BalancesService.applyHcmTruth`, which overwrites
  the cache and emits a reconciliation event when the new value diverges from
  the old one or from outstanding holds.

### Reconciliation event taxonomy
Emitted by `applyHcmTruth` (and the approval path):

| Type | Trigger | Meaning |
|------|---------|---------|
| `CREDIT_DETECTED` | new > previous | HCM increased independently (anniversary / yearly refresh). |
| `DRIFT_DETECTED` | new < previous | HCM decreased independently. |
| `OVER_COMMITTED` | holds > new HCM balance | Our reservations now exceed HCM's balance. |
| `NEGATIVE_BALANCE` | HCM value < 0 | HCM accepted/holds a negative balance (it failed to enforce). |

The first sync of a balance is treated as seeding (no credit/drift event).

---

## 5. Lifecycle & Sequence Flows

### Create (instant feedback — F1–F3)
```
Employee → POST /time-off-requests
  1. compute days (inclusive)
  2. (no idempotency hit) GET HCM realtime balance      ← validates dimensions
  3. Phase 1 (txn): applyHcmTruth(cache := HCM)          ← persists, may emit CREDIT_DETECTED
  4. Phase 2 (txn): if available < days → 422
                    else addHold(days) + persist PENDING request
```
HCM is read **before** opening the write transaction (no network I/O under a
lock). Phase 1 is committed separately so the refreshed cache survives even when
Phase 2 rejects for insufficient balance.

### Approve (commit — F4)
```
Manager → POST /time-off-requests/:id/approve
  1. assert PENDING
  2. HCM.deduct(days, idempotencyKey = requestId)
        ├─ InsufficientBalance → re-read HCM, correct cache, release hold,
        │                         mark REJECTED, return 422   (defensive)
        └─ success → txn: settleApproved(cache := HCM result, release hold),
                          mark APPROVED/committed
                          if HCM result < 0 → emit NEGATIVE_BALANCE (defensive)
```

### Reject / Cancel (F5, F6)
- **Reject (pending):** release hold, no HCM call.
- **Cancel pending:** release hold.
- **Cancel approved:** `HCM.credit(days, key = requestId:cancel)`, then mirror
  the returned balance and mark CANCELLED.

### Sync (F8, F9)
- **Realtime:** `POST /sync/balances/:e/:l/refresh` → `getBalance` → `applyHcmTruth`.
- **Batch push:** `POST /sync/hcm/batch` (HCM → us) → per-record `applyHcmTruth`.
- **Batch pull:** `POST /sync/hcm/pull-batch` → `getBatch` from HCM → reconcile.

---

## 6. API Surface

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/time-off-requests` | Create (optional `Idempotency-Key` header). |
| `GET` | `/time-off-requests/:id` | Fetch one. |
| `GET` | `/time-off-requests?employeeId&locationId&status` | List/filter. |
| `POST` | `/time-off-requests/:id/approve` | Manager approval. |
| `POST` | `/time-off-requests/:id/reject` | Manager rejection. |
| `POST` | `/time-off-requests/:id/cancel` | Cancellation. |
| `GET` | `/balances/:employeeId/:locationId` | Available balance view. |
| `GET` | `/reconciliation-events?employeeId&locationId` | Discrepancy audit trail. |
| `POST` | `/sync/balances/:e/:l/refresh` | Realtime sync of one balance. |
| `POST` | `/sync/hcm/batch` | Ingest a corpus pushed by HCM. |
| `POST` | `/sync/hcm/pull-batch` | Pull + reconcile the whole corpus. |
| `GET` | `/health` | Liveness. |

**Error envelope** (uniform): `{ "error": { "code", "message", "details" } }`.
Codes → HTTP: `INSUFFICIENT_BALANCE`/`INVALID_DIMENSIONS` → 422,
`INVALID_REQUEST` → 400, `INVALID_STATE_TRANSITION`/`CONFLICT` → 409,
`NOT_FOUND` → 404, `HCM_UNAVAILABLE` → 503, `HCM_PROTOCOL_ERROR` → 502.

---

## 7. Defensive HCM Handling (N2)

The brief stresses HCM may not reject what it should. Mitigations:

1. **Local pre-validation.** We never rely solely on HCM: dimensions and
   availability are checked locally first using the freshly synced cache.
2. **Trust-but-verify on writes.** After a deduct we adopt HCM's returned
   balance as truth; if it is negative we emit `NEGATIVE_BALANCE` for operators.
3. **Self-correction on rejection.** If HCM *does* reject at approve time, we
   re-read HCM, correct our cache, release the hold and auto-reject the request.
4. **Protocol validation.** Every HCM payload is shape-checked; malformed bodies
   raise `HCM_PROTOCOL_ERROR` rather than corrupting a balance.
5. **Graceful degradation.** Timeouts/network errors → `HCM_UNAVAILABLE` (503);
   the request stays PENDING for later retry. Idempotent GETs are retried with
   bounded attempts; **mutations are never blindly retried** (they carry an
   idempotency key so HCM can dedupe).

---

## 8. Concurrency & Idempotency (N3, N4)

- **Atomic units.** Check-available + place-hold + persist-request run in one DB
  transaction; nothing is half-applied.
- **Optimistic concurrency.** `Balance` carries a `@VersionColumn`. A single
  transaction loads a balance **once** and routes every mutation through that one
  instance (avoids self-conflict). Conflicts are retried via
  `withConcurrencyRetry`, then surfaced as `409 CONFLICT`.
- **Create idempotency.** Optional `Idempotency-Key` → a unique partial index;
  replays return the original request without a second hold.
- **HCM mutation idempotency.** Deduct uses `requestId`; cancel-credit uses
  `requestId:cancel`. Safe to replay after an ambiguous failure.

---

## 9. Alternatives Considered

| Decision | Chosen | Alternatives & why rejected |
|----------|--------|------------------------------|
| **Balance representation** | `hcmCache − holds` (two scalars) | **(a) Single mutable counter** — cannot distinguish in-flight holds from committed; anniversary merges become guesswork; race-prone. **(b) Full event-sourced ledger** — most auditable but heavy for this scope; we get 80% of the benefit from the reconciliation-event log. The two-scalar model is the sweet spot and trivially absorbs independent HCM changes. |
| **When to write to HCM** | On **approve** (deduct) | **(a) On create** — pollutes HCM with unapproved leave and complicates manager rejection (needs a credit-back). **(b) Only via nightly batch** — breaks "instant feedback" and risks double-spend between syncs. Writing on approve keeps HCM holding only committed leave while holds give instant local feedback. |
| **HCM change detection** | Overwrite cache + classify vs. previous | **(a) Delta/merge math** — fragile when multiple actors change HCM. Because HCM is the Source of Truth, *overwrite* is correct; we only need holds preserved, which they are. |
| **Retry policy** | Retry idempotent GET; never blind-retry mutations | Blind mutation retries risk double-deduction when HCM lacks idempotency. Keying the mutation lets a defensive HCM dedupe while we stay safe if it doesn't. |
| **Persistence** | SQLite + TypeORM (per brief) | Postgres would give real row locks and multi-writer scale (see §11), but the brief mandates SQLite; TypeORM keeps the entity model portable to Postgres later. |
| **Mock HCM** | Standalone NestJS app, stateful, toggle-able | A jest mock alone wouldn't prove the HTTP client or defensive paths. A real server lets e2e tests exercise outages, lenient mode, idempotency and invalid dimensions over the wire. |
| **Concurrency control** | Optimistic (version column) + retry | Pessimistic locking is awkward on SQLite (single writer already serializes). Optimistic + retry is portable to Postgres and explicit about conflicts. |

---

## 10. Testing Strategy (N6)

Chosen because the work is **agentically developed** — the test suite is the
guardrail against regressions, so it spans both fast logic checks and realistic
wire-level behaviour.

- **Unit tests** (in-memory SQLite, fake HCM) cover business logic:
  reconciliation classification, the full request lifecycle incl. defensive
  paths, sync, and date/retry utilities. Thresholds enforced
  (≥85% lines/functions, ≥75% branches).
- **HCM client tests** mock `fetch` to assert status→error mapping, retry
  behaviour, and protocol-error handling.
- **End-to-end tests** boot the **real** Time-Off service and the **real** mock
  HCM over HTTP, and assert: happy path, insufficient balance, invalid
  dimensions, validation, idempotency, reject/cancel, approved-cancel credit,
  illegal transitions, anniversary credit, batch/pull sync, over-commitment,
  HCM outage at create/approve, and HCM failing to enforce (negative detection).

See `README.md` for commands and `coverage/` for the generated report.

---

## 11. Operational Concerns & Future Work

- **Schema management.** `synchronize: true` is used for the exercise; production
  would switch to versioned TypeORM **migrations**.
- **Scale / multi-writer.** SQLite is single-writer. Production should move to
  **Postgres** (the TypeORM model ports directly) for row-level locking and
  horizontal scale; the optimistic-version strategy already anticipates this.
- **Scheduled reconciliation.** A cron/worker should periodically run
  `pull-batch` and recompute holds from live requests to repair any drift.
- **Eventing.** Replace HTTP batch with a durable queue / webhook with
  signatures and a dead-letter path.
- **Alerting.** Wire `reconciliation_events` (esp. `NEGATIVE_BALANCE`,
  `OVER_COMMITTED`) to monitoring.
- **Richer leave model.** Business-day/holiday calendars, fractional days,
  accrual policies, per-policy balances.
```
