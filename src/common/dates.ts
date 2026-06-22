import { InvalidRequestError } from './domain-errors';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Number of inclusive calendar days between two YYYY-MM-DD dates.
 *
 * NOTE: business-day / holiday-aware calculation is intentionally out of scope
 * (see TRD §Out of Scope); leave is counted as inclusive calendar days.
 */
export function inclusiveDayCount(startDate: string, endDate: string): number {
  const start = parseDateOnly(startDate, 'startDate');
  const end = parseDateOnly(endDate, 'endDate');
  if (end < start) {
    throw new InvalidRequestError('endDate must be on or after startDate', {
      startDate,
      endDate,
    });
  }
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.round((end.getTime() - start.getTime()) / msPerDay) + 1;
}

function parseDateOnly(value: string, field: string): Date {
  const dateOnly = value.length >= 10 ? value.slice(0, 10) : value;
  if (!ISO_DATE.test(dateOnly)) {
    throw new InvalidRequestError(`${field} must be a valid YYYY-MM-DD date`, {
      [field]: value,
    });
  }
  const date = new Date(`${dateOnly}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    throw new InvalidRequestError(`${field} is not a real date`, {
      [field]: value,
    });
  }
  return date;
}
