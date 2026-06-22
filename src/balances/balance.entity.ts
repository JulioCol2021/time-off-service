import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

/**
 * Local projection of a single (employee, location) leave balance.
 *
 * Design: HCM is the Source of Truth, so we cache its number in
 * `hcmBalanceDays` and track our own uncommitted reservations in
 * `pendingHoldDays`. The value shown to employees is the derived
 * `availableDays = hcmBalanceDays - pendingHoldDays`.
 *
 * This separation is what makes independent HCM changes (e.g. a work
 * anniversary bonus) reconcile cleanly: a batch/realtime sync only ever
 * overwrites `hcmBalanceDays`, and the available figure recomputes for free
 * while in-flight requests keep their holds.
 */
@Entity('balances')
@Index(['employeeId', 'locationId'], { unique: true })
export class Balance {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  employeeId!: string;

  @Column()
  locationId!: string;

  /** Last known available balance reported by HCM (Source of Truth cache). */
  @Column('integer', { default: 0 })
  hcmBalanceDays!: number;

  /** Days reserved by PENDING requests not yet committed to HCM. */
  @Column('integer', { default: 0 })
  pendingHoldDays!: number;

  /** When `hcmBalanceDays` was last refreshed from HCM. */
  @Column('datetime', { nullable: true })
  hcmLastSyncedAt!: Date | null;

  /** Optimistic concurrency guard for local mutations. */
  @VersionColumn()
  version!: number;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;

  get availableDays(): number {
    return this.hcmBalanceDays - this.pendingHoldDays;
  }
}
