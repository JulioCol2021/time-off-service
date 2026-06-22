import request from 'supertest';
import { startHarness, Harness } from './utils/harness';

describe('Time-off lifecycle (e2e)', () => {
  let h: Harness;
  let http: ReturnType<typeof request>;

  const EMP = 'emp-1';
  const LOC = 'loc-us';
  const fiveDays = { startDate: '2026-07-01', endDate: '2026-07-05' };

  beforeAll(async () => {
    h = await startHarness();
    http = request(h.app.getHttpServer());
  });

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset({
      balances: [
        { employeeId: EMP, locationId: LOC, balanceDays: 10 },
        { employeeId: 'emp-2', locationId: 'loc-eu', balanceDays: 25 },
      ],
    });
  });

  const create = (body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    http
      .post('/time-off-requests')
      .set(headers)
      .send({ employeeId: EMP, locationId: LOC, ...fiveDays, ...body });

  const getBalance = (emp = EMP, loc = LOC) =>
    http.get(`/balances/${emp}/${loc}`);

  it('GET /health returns ok', async () => {
    const res = await http.get('/health').expect(200);
    expect(res.body.status).toBe('ok');
  });

  it('runs the happy path: create → hold → approve → commit', async () => {
    const created = await create().expect(201);
    expect(created.body.status).toBe('PENDING');
    expect(created.body.days).toBe(5);

    const held = await getBalance().expect(200);
    expect(held.body.availableDays).toBe(5);
    expect(held.body.pendingHoldDays).toBe(5);
    expect(held.body.hcmBalanceDays).toBe(10);

    const approved = await http
      .post(`/time-off-requests/${created.body.id}/approve`)
      .send({ note: 'ok' })
      .expect(200);
    expect(approved.body.status).toBe('APPROVED');
    expect(approved.body.committedToHcm).toBe(true);

    const settled = await getBalance().expect(200);
    expect(settled.body.availableDays).toBe(5);
    expect(settled.body.pendingHoldDays).toBe(0);
    expect(settled.body.hcmBalanceDays).toBe(5);
  });

  it('rejects a request that exceeds the balance with 422 INSUFFICIENT_BALANCE', async () => {
    const res = await create({ endDate: '2026-07-31' }).expect(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_BALANCE');
  });

  it('rejects an unknown employee/location with 422 INVALID_DIMENSIONS', async () => {
    const res = await create({ locationId: 'loc-unknown' }).expect(422);
    expect(res.body.error.code).toBe('INVALID_DIMENSIONS');
  });

  it('rejects a malformed payload with 400 INVALID_REQUEST', async () => {
    const res = await http
      .post('/time-off-requests')
      .send({ employeeId: EMP }) // missing fields
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_REQUEST');
  });

  it('is idempotent on the Idempotency-Key header', async () => {
    const first = await create({}, { 'Idempotency-Key': 'abc' }).expect(201);
    const second = await create({}, { 'Idempotency-Key': 'abc' }).expect(201);
    expect(second.body.id).toBe(first.body.id);

    const balance = await getBalance().expect(200);
    expect(balance.body.pendingHoldDays).toBe(5); // held only once
  });

  it('releases the hold when a pending request is rejected', async () => {
    const created = await create().expect(201);
    await http
      .post(`/time-off-requests/${created.body.id}/reject`)
      .send({ note: 'no' })
      .expect(200);
    const balance = await getBalance().expect(200);
    expect(balance.body.availableDays).toBe(10);
  });

  it('releases the hold when a pending request is cancelled', async () => {
    const created = await create().expect(201);
    const cancelled = await http
      .post(`/time-off-requests/${created.body.id}/cancel`)
      .expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    const balance = await getBalance().expect(200);
    expect(balance.body.availableDays).toBe(10);
  });

  it('credits HCM back when an approved request is cancelled', async () => {
    const created = await create().expect(201);
    await http.post(`/time-off-requests/${created.body.id}/approve`).expect(200);
    await http.post(`/time-off-requests/${created.body.id}/cancel`).expect(200);

    const balance = await getBalance().expect(200);
    expect(balance.body.hcmBalanceDays).toBe(10); // credited back
    expect(balance.body.availableDays).toBe(10);
  });

  it('returns 409 when approving a non-pending request', async () => {
    const created = await create().expect(201);
    await http.post(`/time-off-requests/${created.body.id}/approve`).expect(200);
    const res = await http
      .post(`/time-off-requests/${created.body.id}/approve`)
      .expect(409);
    expect(res.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('returns 404 for an unknown request id', async () => {
    const res = await http
      .get('/time-off-requests/00000000-0000-0000-0000-000000000000')
      .expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('lists requests filtered by status', async () => {
    const a = await create().expect(201);
    await http.post(`/time-off-requests/${a.body.id}/reject`).expect(200);
    await create().expect(201);

    const pending = await http
      .get('/time-off-requests')
      .query({ employeeId: EMP, status: 'pending' })
      .expect(200);
    expect(pending.body).toHaveLength(1);
    expect(pending.body[0].status).toBe('PENDING');
  });
});
