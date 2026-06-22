import { Module } from '@nestjs/common';
import { HttpHcmClient } from './http-hcm-client.service';
import { HCM_CLIENT } from './hcm.types';

/**
 * Provides the HCM client behind the {@link HCM_CLIENT} token so consumers
 * depend on the interface, not the HTTP implementation. Tests can override the
 * token with an in-memory fake.
 */
@Module({
  providers: [{ provide: HCM_CLIENT, useClass: HttpHcmClient }],
  exports: [HCM_CLIENT],
})
export class HcmModule {}
