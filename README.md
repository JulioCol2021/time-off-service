# Time-Off Microservice

A NestJS + SQLite microservice that manages the lifecycle of employee time-off
requests while keeping leave balances consistent with an external **HCM**
(Human Capital Management) system — the Source of Truth for balances.

> Full design rationale, challenges, and alternatives analysis live in
> **[TRD.md](./TRD.md)**.

---

## Why this is interesting

Balances live in two places. HCM owns the authoritative number, but employees
need **instant feedback** from ExampleHR, and HCM can change balances on its own
(e.g. a work-anniversary bonus) — and may **fail to reject** invalid operations.
The service solves this with a simple, robust model:

```
availableDays = hcmBalanceDays (cached Source-of-Truth) − pendingHoldDays (local reservations)
```

…plus a reconciliation audit trail that records every discrepancy instead of
trusting HCM blindly. See [TRD §4](./TRD.md#4-core-design--the-balance-integrity-model).

---

## Architecture

```
                    ┌─────────────────────────────────────────┐
   Employee /       │            Time-Off Service              │
   Manager  ───────▶│  TimeOff ─▶ Balances ◀─ Sync             │
   (REST)           │     │          │          │              │
                    │     └──── HcmClient ──────┘              │
                    │            (HTTP)                         │
                    │   TypeORM ── SQLite (balances, requests, │
                    │              reconciliation_events)       │
                    └───────────────────┬─────────────────────┘
                                        │ realtime get/deduct/credit + batch
                                        ▼
                          ┌──────────────────────────┐
                          │   Mock HCM server         │  (stateful, toggle-able)
                          │   /hcm/v1/...             │
                          └──────────────────────────┘
```

Modules: `time-off`, `balances` (+ reconciliation), `sync`, `hcm` (client).
The HCM client sits behind an interface token (`HCM_CLIENT`) so it can be swapped
for a fake in tests.

---

## Prerequisites

- Node.js ≥ 20 (developed on 22)
- npm

## Install

```bash
npm install
```

## Run

Start the **mock HCM** (seeds `emp-1/loc-us=10`, `emp-2/loc-eu=25`):

```bash
npm run start:mock          # http://localhost:4000
```

In another terminal, start the **service**:

```bash
cp .env.example .env        # optional; defaults already point at the mock
npm run start               # http://localhost:3000
```

Quick smoke test:

```bash
curl localhost:3000/health

# Create a 5-day request
curl -X POST localhost:3000/time-off-requests \
  -H 'content-type: application/json' \
  -d '{"employeeId":"emp-1","locationId":"loc-us","startDate":"2026-07-01","endDate":"2026-07-05"}'

# Check the balance (available = 10 − 5 hold)
curl localhost:3000/balances/emp-1/loc-us
```

---

## API

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/time-off-requests` | Create a request. Optional `Idempotency-Key` header. |
| `GET` | `/time-off-requests/:id` | Fetch one request. |
| `GET` | `/time-off-requests?employeeId&locationId&status` | List / filter. |
| `POST` | `/time-off-requests/:id/approve` | Approve → commit deduction to HCM. |
| `POST` | `/time-off-requests/:id/reject` | Reject a pending request. |
| `POST` | `/time-off-requests/:id/cancel` | Cancel (credits HCM back if approved). |
| `GET` | `/balances/:employeeId/:locationId` | Current available balance. |
| `GET` | `/reconciliation-events?employeeId&locationId` | Discrepancy audit trail. |
| `POST` | `/sync/balances/:e/:l/refresh` | Realtime-sync one balance from HCM. |
| `POST` | `/sync/hcm/batch` | Ingest a corpus pushed by HCM. |
| `POST` | `/sync/hcm/pull-batch` | Pull + reconcile the whole corpus. |
| `GET` | `/health` | Liveness. |

Errors use a uniform envelope:

```json
{ "error": { "code": "INSUFFICIENT_BALANCE", "message": "...", "details": { } } }
```

---

## Testing & coverage

The value of this submission is in the tests (agentic development). There are
**72 tests** across unit and end-to-end suites.

```bash
npm test            # unit tests
npm run test:cov    # unit tests + coverage report (./coverage)
npm run test:e2e    # e2e: real service + real mock HCM over HTTP
npm run test:all    # unit (with coverage) then e2e
```

- **Unit** (`src/**/*.spec.ts`) — reconciliation logic, request lifecycle incl.
  defensive paths, sync, HCM HTTP client (mocked `fetch`), date/retry utils.
  Thresholds enforced in `jest.config.js` (≥85% lines/functions, ≥75% branches).
- **E2E** (`test/*.e2e-spec.ts`) — boots the service against a live mock HCM and
  drives full flows over HTTP, including HCM outages, HCM failing to enforce
  (negative-balance detection), anniversary credits, and batch reconciliation.

The mock HCM (`mock-hcm/`) is configurable so tests can simulate adverse HCM
behaviour:

| Control | Effect |
|---------|--------|
| `enforceBalance: false` | HCM does **not** reject over-deductions (proves we detect it). |
| `simulateUnavailable: true` | All operational calls return 503. |
| unseeded dimension | 404 → invalid-combination handling. |
| `idempotencyKey` | deduct/credit are deduped. |
| `POST /hcm/v1/.../adjust` | Simulate an independent change (anniversary bonus). |

---

## Project structure

```
src/
  balances/      Balance + ReconciliationEvent entities, BalancesService, controller
  time-off/      TimeOffRequest entity, TimeOffService (lifecycle), controller
  sync/          SyncService (realtime + batch reconciliation), controller
  hcm/           HcmClient interface + resilient HTTP implementation
  common/        domain errors, exception filter, date & retry utilities
  testing/       in-memory DB + fake HCM client (test-only)
mock-hcm/        standalone, stateful mock HCM server
test/            end-to-end specs + harness
TRD.md           Technical Requirements Document
```

## Notes

- `synchronize: true` (auto schema) is used for the exercise; production would
  use TypeORM migrations and likely Postgres for multi-writer scale. See
  [TRD §11](./TRD.md#11-operational-concerns--future-work).
