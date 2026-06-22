import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type ReconciliationType =
  /** HCM independently increased a balance (e.g. anniversary/yearly refresh). */
  | 'CREDIT_DETECTED'
  /** HCM independently decreased a balance below what we had projected. */
  | 'DRIFT_DETECTED'
  /** Outstanding holds now exceed HCM's balance (we are over-committed). */
  | 'OVER_COMMITTED'
  /** A mutation drove (or left) HCM balance negative — HCM failed to reject. */
  | 'NEGATIVE_BALANCE'
  /** Our cached number disagreed with HCM at read time and was corrected. */
  | 'CACHE_CORRECTED';

/**
 * Append-only audit trail of every discrepancy detected between our local
 * projection and HCM. This is the backbone of the "be defensive" requirement:
 * instead of trusting that HCM always reports errors, we record and surface
 * anomalies for operators (and tests) to assert on.
 */
@Entity('reconciliation_events')
@Index(['employeeId', 'locationId'])
export class ReconciliationEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('text')
  type!: ReconciliationType;

  @Column()
  employeeId!: string;

  @Column()
  locationId!: string;

  @Column('integer', { nullable: true })
  previousHcmBalanceDays!: number | null;

  @Column('integer', { nullable: true })
  newHcmBalanceDays!: number | null;

  @Column('integer', { nullable: true })
  pendingHoldDays!: number | null;

  @Column('text')
  detail!: string;

  @CreateDateColumn()
  detectedAt!: Date;
}
