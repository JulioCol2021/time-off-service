import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum TimeOffStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

/** Statuses that still hold a reservation against the local balance. */
export const HOLDING_STATUSES: readonly TimeOffStatus[] = [TimeOffStatus.PENDING];

@Entity('time_off_requests')
@Index(['employeeId', 'locationId'])
@Index(['idempotencyKey'], { unique: true, where: 'idempotencyKey IS NOT NULL' })
export class TimeOffRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  employeeId!: string;

  @Column()
  locationId!: string;

  /** Inclusive start date, stored as YYYY-MM-DD. */
  @Column('date')
  startDate!: string;

  /** Inclusive end date, stored as YYYY-MM-DD. */
  @Column('date')
  endDate!: string;

  /** Whole-day duration (currently inclusive calendar days). */
  @Column('integer')
  days!: number;

  @Column('text', { default: TimeOffStatus.PENDING })
  status!: TimeOffStatus;

  /** True once the deduction has been committed to HCM (after approval). */
  @Column({ default: false })
  committedToHcm!: boolean;

  /** Caller-supplied idempotency key for safe create retries. */
  @Column('text', { nullable: true })
  idempotencyKey!: string | null;

  /** Reference returned by HCM for the committed mutation, if any. */
  @Column('text', { nullable: true })
  hcmReference!: string | null;

  @Column('text', { nullable: true })
  reason!: string | null;

  @Column('text', { nullable: true })
  decisionNote!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
