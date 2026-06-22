import { inclusiveDayCount } from './dates';
import { InvalidRequestError } from './domain-errors';

describe('inclusiveDayCount', () => {
  it('counts a single day as 1', () => {
    expect(inclusiveDayCount('2026-01-10', '2026-01-10')).toBe(1);
  });

  it('counts an inclusive range', () => {
    expect(inclusiveDayCount('2026-01-10', '2026-01-12')).toBe(3);
  });

  it('handles month boundaries', () => {
    expect(inclusiveDayCount('2026-01-30', '2026-02-02')).toBe(4);
  });

  it('accepts ISO datetime strings by truncating to the date', () => {
    expect(
      inclusiveDayCount('2026-01-10T09:00:00Z', '2026-01-11T23:00:00Z'),
    ).toBe(2);
  });

  it('rejects an end date before the start date', () => {
    expect(() => inclusiveDayCount('2026-01-12', '2026-01-10')).toThrow(
      InvalidRequestError,
    );
  });

  it('rejects a malformed date', () => {
    expect(() => inclusiveDayCount('not-a-date', '2026-01-10')).toThrow(
      InvalidRequestError,
    );
  });

  it('rejects an impossible calendar date', () => {
    expect(() => inclusiveDayCount('2026-13-40', '2026-12-01')).toThrow(
      InvalidRequestError,
    );
  });
});
