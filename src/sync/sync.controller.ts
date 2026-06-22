import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { toBalanceView } from '../balances/balance.view';
import { BatchSyncDto } from './dto/batch-sync.dto';
import { BatchSyncSummary, SyncService } from './sync.service';

@Controller('sync')
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  /** Realtime refresh of one (employee, location) from HCM. */
  @Post('balances/:employeeId/:locationId/refresh')
  @HttpCode(HttpStatus.OK)
  async refreshOne(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
  ) {
    const outcome = await this.sync.refreshOne(employeeId, locationId);
    return {
      balance: toBalanceView(outcome.balance),
      reconciliationTypes: outcome.reconciliationTypes,
    };
  }

  /** HCM pushes the whole corpus (or a delta) to ExampleHR for reconciliation. */
  @Post('hcm/batch')
  @HttpCode(HttpStatus.OK)
  async ingestBatch(@Body() dto: BatchSyncDto): Promise<BatchSyncSummary> {
    return this.sync.ingestBatch(dto.balances);
  }

  /** ExampleHR proactively pulls the corpus from HCM's batch endpoint. */
  @Post('hcm/pull-batch')
  @HttpCode(HttpStatus.OK)
  async pullBatch(): Promise<BatchSyncSummary> {
    return this.sync.pullBatchFromHcm();
  }
}
