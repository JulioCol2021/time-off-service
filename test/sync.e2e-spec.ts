import request from 'supertest';
import { startHarness, Harness } from './utils/harness';

describe('HCM synchronization (e2e)', () => {
  let h: Harness;
  let http: ReturnType<typeof request>;

  const EMP = 'emp-1';
  const LOC = 'loc-us';
  const fiveDays = { startDate: '2026-08-03', endDate: '2026-08-07' };

  beforeAll(async () => {
    h = await startHarness();
    http = request(h.app.getHttpServer());
  });

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset({
      balances: [{ employeeId: EMP, locationId: LOC, balanceDays: 10 }],
    });
  });

  const createFive = () =>
    http
      .post('/time-off-requests')
      .send({ employeeId: EMP, locationId: LOC, ...fiveDays })
      .expect(201);

  it('refreshes a single balance from HCM in realtime', async () => {
    const res = await http
      .post(`/sync/balances/${EMP}/${LOC}/refresh`)
      .expect(200);
    expect(res.body.balance.hcmBalanceDays).toBe(10);
    expect(res.body.reconciliationTypes).toEqual([]);
  });

  it('absorbs a work-anniversary credit without dropping pending holds', async () => {
    await createFive(); // hold 5 of 10 → available 5

    // HCM independently grants a 5-day anniversary bonus.
    h.mock.adjust(EMP, LOC, 5);

    const res = await http
      .post(`/sync/balances/${EMP}/${LOC}/refresh`)
      .expect(200);
    expect(res.body.balance.hcmBalanceDays).toBe(15);
    expect(res.body.balance.availableDays).toBe(10); // 15 - 5 hold
    expect(res.body.reconciliationTypes).toContain('CREDIT_DETECTED');

    const events = await http
      .get('/reconciliation-events')
      .query({ employeeId: EMP })
      .expect(200);
    expect(events.body[0].type).toBe('CREDIT_DETECTED');
  });

  it('reconciles a corpus pushed by HCM (batch)', async () => {
    const res = await http
      .post('/sync/hcm/batch')
      .send({
        balances: [
          { employeeId: EMP, locationId: LOC, balanceDays: 8 },
          { employeeId: 'emp-9', locationId: 'loc-x', balanceDays: 30 },
        ],
      })
      .expect(200);
    expect(res.body.processed).toBe(2);

    const balance = await http.get(`/balances/emp-9/loc-x`).expect(200);
    expect(balance.body.availableDays).toBe(30);
  });

  it('pulls the whole corpus from HCM and flags over-commitment', async () => {
    // Hold 8 of 10.
    await http
      .post('/time-off-requests')
      .send({
        employeeId: EMP,
        locationId: LOC,
        startDate: '2026-08-01',
        endDate: '2026-08-08',
      })
      .expect(201);

    // HCM independently collapses the balance to 3 (holds now exceed it).
    h.mock.adjust(EMP, LOC, -7);

    const res = await http.post('/sync/hcm/pull-batch').expect(200);
    expect(res.body.reconciliationEvents).toBeGreaterThanOrEqual(1);
    const types = res.body.outcomes.flatMap(
      (o: { reconciliationTypes: string[] }) => o.reconciliationTypes,
    );
    expect(types).toContain('OVER_COMMITTED');
  });
});
