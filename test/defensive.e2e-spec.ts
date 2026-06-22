import request from 'supertest';
import { startHarness, Harness } from './utils/harness';

/**
 * Exercises the "be defensive about HCM" requirement: HCM may be unavailable,
 * and it may FAIL to reject invalid/over-deductions. The service must degrade
 * gracefully and record reconciliation events rather than trust HCM blindly.
 */
describe('Defensive HCM handling (e2e)', () => {
  let h: Harness;
  let http: ReturnType<typeof request>;

  const EMP = 'emp-1';
  const LOC = 'loc-us';
  const fiveDays = { startDate: '2026-09-01', endDate: '2026-09-05' };

  beforeAll(async () => {
    h = await startHarness();
    http = request(h.app.getHttpServer());
  });

  afterAll(async () => {
    await h.close();
  });

  const seed = (options = {}) =>
    h.reset({
      balances: [{ employeeId: EMP, locationId: LOC, balanceDays: 10 }],
      ...options,
    });

  const createFive = () =>
    http
      .post('/time-off-requests')
      .send({ employeeId: EMP, locationId: LOC, ...fiveDays });

  it('returns 503 when HCM is unavailable at create time', async () => {
    await seed();
    h.mock.setUnavailable(true);
    const res = await createFive().expect(503);
    expect(res.body.error.code).toBe('HCM_UNAVAILABLE');
  });

  it('keeps a request PENDING when HCM is unavailable at approve time', async () => {
    await seed();
    const created = await createFive().expect(201);
    h.mock.setUnavailable(true);
    await http
      .post(`/time-off-requests/${created.body.id}/approve`)
      .expect(503);
    h.mock.setUnavailable(false);
    const reloaded = await http
      .get(`/time-off-requests/${created.body.id}`)
      .expect(200);
    expect(reloaded.body.status).toBe('PENDING');
  });

  it('auto-rejects and corrects the cache when HCM rejects an over-deduction', async () => {
    await seed();
    const created = await createFive().expect(201); // hold 5 of 10
    h.mock.adjust(EMP, LOC, -7); // HCM independently drops to 3

    const res = await http
      .post(`/time-off-requests/${created.body.id}/approve`)
      .expect(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_BALANCE');

    const reloaded = await http
      .get(`/time-off-requests/${created.body.id}`)
      .expect(200);
    expect(reloaded.body.status).toBe('REJECTED');

    const balance = await http.get(`/balances/${EMP}/${LOC}`).expect(200);
    expect(balance.body.availableDays).toBe(3); // cache corrected, hold freed
  });

  it('detects a negative balance when HCM silently accepts an over-deduction', async () => {
    await seed({ enforceBalance: false }); // HCM will NOT reject
    const created = await createFive().expect(201); // hold 5 of 10
    h.mock.adjust(EMP, LOC, -7); // HCM silently drops to 3

    const approved = await http
      .post(`/time-off-requests/${created.body.id}/approve`)
      .expect(200);
    expect(approved.body.status).toBe('APPROVED');

    const balance = await http.get(`/balances/${EMP}/${LOC}`).expect(200);
    expect(balance.body.hcmBalanceDays).toBe(-2); // HCM went negative

    const events = await http
      .get('/reconciliation-events')
      .query({ employeeId: EMP })
      .expect(200);
    const types = events.body.map((e: { type: string }) => e.type);
    expect(types).toContain('NEGATIVE_BALANCE');
  });
});
