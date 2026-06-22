import { Controller, Get, Param, Query } from '@nestjs/common';
import { BalancesService } from './balances.service';
import { BalanceView, toBalanceView } from './balance.view';
import { ReconciliationEvent } from './reconciliation-event.entity';

@Controller()
export class BalancesController {
  constructor(private readonly balances: BalancesService) {}

  /** Current available balance for an (employee, location). */
  @Get('balances/:employeeId/:locationId')
  async getOne(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
  ): Promise<BalanceView> {
    const balance = await this.balances.getBalanceOrThrow(employeeId, locationId);
    return toBalanceView(balance);
  }

  /** Reconciliation audit trail, optionally filtered by dimensions. */
  @Get('reconciliation-events')
  async listEvents(
    @Query('employeeId') employeeId?: string,
    @Query('locationId') locationId?: string,
  ): Promise<ReconciliationEvent[]> {
    return this.balances.listReconciliationEvents({ employeeId, locationId });
  }
}
