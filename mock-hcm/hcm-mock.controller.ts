import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { HcmMockService, ResetOptions } from './hcm-mock.service';

interface MutationBody {
  days: number;
  idempotencyKey: string;
}

/**
 * HTTP surface of the mock HCM. Routes mirror the contract the production HCM
 * is assumed to expose, so {@link HttpHcmClient} talks to it unchanged.
 */
@Controller('hcm/v1')
export class HcmMockController {
  constructor(private readonly hcm: HcmMockService) {}

  @Get('employees/:employeeId/locations/:locationId/balance')
  getBalance(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
  ) {
    return this.hcm.getBalance(employeeId, locationId);
  }

  @Get('balances')
  getBatch() {
    return this.hcm.getBatch();
  }

  @Post('employees/:employeeId/locations/:locationId/deduct')
  @HttpCode(200)
  deduct(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
    @Body() body: MutationBody,
  ) {
    return this.hcm.deduct(employeeId, locationId, body.days, body.idempotencyKey);
  }

  @Post('employees/:employeeId/locations/:locationId/credit')
  @HttpCode(200)
  credit(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
    @Body() body: MutationBody,
  ) {
    return this.hcm.credit(employeeId, locationId, body.days, body.idempotencyKey);
  }

  /** Simulate an independent HCM change (work-anniversary / yearly refresh). */
  @Post('employees/:employeeId/locations/:locationId/adjust')
  @HttpCode(200)
  adjust(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
    @Body() body: { delta: number },
  ) {
    return this.hcm.adjust(employeeId, locationId, body.delta);
  }

  // --- test control plane --------------------------------------------------

  @Post('_test/reset')
  @HttpCode(200)
  reset(@Body() options: ResetOptions) {
    this.hcm.reset(options);
    return { ok: true };
  }

  @Post('_test/unavailable')
  @HttpCode(200)
  setUnavailable(@Body() body: { value: boolean }) {
    this.hcm.setUnavailable(body.value);
    return { ok: true, simulateUnavailable: body.value };
  }
}
