import { TimeOffRequest, TimeOffStatus } from './time-off-request.entity';

export interface TimeOffRequestView {
  id: string;
  employeeId: string;
  locationId: string;
  startDate: string;
  endDate: string;
  days: number;
  status: TimeOffStatus;
  committedToHcm: boolean;
  hcmReference: string | null;
  reason: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export function toTimeOffRequestView(r: TimeOffRequest): TimeOffRequestView {
  return {
    id: r.id,
    employeeId: r.employeeId,
    locationId: r.locationId,
    startDate: r.startDate,
    endDate: r.endDate,
    days: r.days,
    status: r.status,
    committedToHcm: r.committedToHcm,
    hcmReference: r.hcmReference,
    reason: r.reason,
    decisionNote: r.decisionNote,
    createdAt:
      r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
    updatedAt:
      r.updatedAt instanceof Date ? r.updatedAt.toISOString() : r.updatedAt,
  };
}
