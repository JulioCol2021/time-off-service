import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BalancesService } from '../balances/balances.service';
import { Balance } from '../balances/balance.entity';
import { withConcurrencyRetry } from '../common/retry';
import { HCM_CLIENT, HcmBalance, HcmClient } from '../hcm/hcm.types';
import { BatchBalanceItemDto } from './dto/batch-sync.dto';

export interface SyncOutcome {
  employeeId: string;
  locationId: string;
  balance: Balance;
  reconciliationTypes: string[];
}

export interface BatchSyncSummary {
  processed: number;
  reconciliationEvents: number;
  outcomes: SyncOutcome[];
}

/**
 * Brings the local projection in line with HCM, the Source of Truth.
 *
 * Two ingress paths, both funnelled through {@link BalancesService.applyHcmTruth}
 * so anomaly detection is identical regardless of source:
 *  - realtime refresh of a single (employee, location)
 *  - batch reconciliation of the whole corpus (pushed by HCM or pulled by us)
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly balances: BalancesService,
    @Inject(HCM_CLIENT) private readonly hcm: HcmClient,
  ) {}

  /** Pull the realtime balance for one dimension set and reconcile. */
  async refreshOne(
    employeeId: string,
    locationId: string,
  ): Promise<SyncOutcome> {
    const truth = await this.hcm.getBalance(employeeId, locationId);
    return this.applyOne(truth);
  }

  /** Ingest a corpus pushed by HCM (e.g. webhook / scheduled export). */
  async ingestBatch(items: BatchBalanceItemDto[]): Promise<BatchSyncSummary> {
    const outcomes: SyncOutcome[] = [];
    for (const item of items) {
      outcomes.push(
        await this.applyOne({
          employeeId: item.employeeId,
          locationId: item.locationId,
          balanceDays: item.balanceDays,
          asOf: item.asOf ?? new Date().toISOString(),
        }),
      );
    }
    return this.summarise(outcomes);
  }

  /** Pull the whole corpus from HCM's batch endpoint and reconcile it. */
  async pullBatchFromHcm(): Promise<BatchSyncSummary> {
    const corpus = await this.hcm.getBatch();
    const outcomes: SyncOutcome[] = [];
    for (const record of corpus) {
      outcomes.push(await this.applyOne(record));
    }
    return this.summarise(outcomes);
  }

  private async applyOne(truth: HcmBalance): Promise<SyncOutcome> {
    return withConcurrencyRetry(() =>
      this.dataSource.transaction(async (manager) => {
        const { balance, events } = await this.balances.applyHcmTruth(
          truth.employeeId,
          truth.locationId,
          truth.balanceDays,
          new Date(truth.asOf),
          manager,
        );
        return {
          employeeId: truth.employeeId,
          locationId: truth.locationId,
          balance,
          reconciliationTypes: events.map((e) => e.type),
        };
      }),
    );
  }

  private summarise(outcomes: SyncOutcome[]): BatchSyncSummary {
    const reconciliationEvents = outcomes.reduce(
      (sum, o) => sum + o.reconciliationTypes.length,
      0,
    );
    if (reconciliationEvents > 0) {
      this.logger.warn(
        `Batch sync produced ${reconciliationEvents} reconciliation event(s) across ${outcomes.length} record(s)`,
      );
    }
    return {
      processed: outcomes.length,
      reconciliationEvents,
      outcomes,
    };
  }
}
