import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { HcmMockModule } from './hcm-mock.module';
import { HcmMockService } from './hcm-mock.service';

/**
 * Standalone mock HCM server. Run with `npm run start:mock`.
 * Seeds a couple of balances so it is useful for manual exploration.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(HcmMockModule);
  app.get(HcmMockService).reset({
    balances: [
      { employeeId: 'emp-1', locationId: 'loc-us', balanceDays: 10 },
      { employeeId: 'emp-2', locationId: 'loc-eu', balanceDays: 25 },
    ],
  });
  const port = parseInt(process.env.MOCK_HCM_PORT ?? '4000', 10);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`Mock HCM listening on http://localhost:${port}`);
}

void bootstrap();
