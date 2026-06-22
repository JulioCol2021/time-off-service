import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { DomainExceptionFilter } from '../../src/common/domain-exception.filter';
import { HcmMockModule } from '../../mock-hcm/hcm-mock.module';
import { HcmMockService, ResetOptions } from '../../mock-hcm/hcm-mock.service';

export interface Harness {
  app: INestApplication;
  mockApp: INestApplication;
  mock: HcmMockService;
  dataSource: DataSource;
  /** Reset both the mock HCM and the local database to a clean state. */
  reset(options?: ResetOptions): Promise<void>;
  close(): Promise<void>;
}

/**
 * Boots a *real* mock HCM HTTP server and the Time-Off service wired to talk to
 * it over HTTP — the closest thing to production short of a live HCM.
 */
export async function startHarness(): Promise<Harness> {
  // 1) Real mock HCM server on an ephemeral port.
  const mockModule = await Test.createTestingModule({
    imports: [HcmMockModule],
  }).compile();
  const mockApp = mockModule.createNestApplication();
  await mockApp.listen(0);
  const mockUrl = await mockApp.getUrl();
  const mock = mockApp.get(HcmMockService);

  // 2) Point the service at the mock and use an isolated in-memory database.
  process.env.HCM_BASE_URL = mockUrl.replace('[::1]', '127.0.0.1');
  process.env.DATABASE_PATH = ':memory:';
  process.env.HCM_TIMEOUT_MS = '2000';

  const appModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = appModule.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new DomainExceptionFilter());
  await app.init();

  const dataSource = app.get(DataSource);

  return {
    app,
    mockApp,
    mock,
    dataSource,
    async reset(options?: ResetOptions) {
      mock.reset(options);
      await dataSource.synchronize(true); // drop + recreate schema
    },
    async close() {
      await app.close();
      await mockApp.close();
    },
  };
}
