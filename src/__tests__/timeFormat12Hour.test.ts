import { describe, it, expect } from 'vitest';
import {
  formatCairoDateTime,
  formatCairoDateTime24,
  formatCairoTime12Hour,
  formatScheduleText12Hour,
  formatTime12Hour,
  formatTimeRange12Hour,
  isoToCairoDateTimeLocal,
} from '../services/portalPayloadValidation';

describe('12-Hour Time Formatting Helpers', () => {
  it('formats 24-hour clock strings into natural 12-hour EN and AR strings', () => {
    expect(formatTime12Hour('00:00', 'en')).toBe('12:00 AM');
    expect(formatTime12Hour('00:30', 'ar')).toBe('12:30 ص');
    expect(formatTime12Hour('01:05', 'en')).toBe('1:05 AM');
    expect(formatTime12Hour('11:59', 'en')).toBe('11:59 AM');
    expect(formatTime12Hour('12:00', 'en')).toBe('12:00 PM');
    expect(formatTime12Hour('12:00', 'ar')).toBe('12:00 م');
    expect(formatTime12Hour('13:00', 'en')).toBe('1:00 PM');
    expect(formatTime12Hour('13:00', 'ar')).toBe('1:00 م');
    expect(formatTime12Hour('16:00:00', 'en')).toBe('4:00 PM');
    expect(formatTime12Hour('23:45', 'en')).toBe('11:45 PM');
    expect(formatTime12Hour('23:45', 'ar')).toBe('11:45 م');
    expect(formatTime12Hour('09:00 AM', 'en')).toBe('9:00 AM');
    expect(formatTime12Hour(null, 'en')).toBe('');
  });

  it('formats time ranges and multi-session schedule strings into 12-hour format', () => {
    expect(formatTimeRange12Hour('13:00', '15:30', 'en')).toBe('1:00 PM - 3:30 PM');
    expect(formatTimeRange12Hour('13:00', '15:30', 'ar')).toBe('1:00 م - 3:30 م');
    expect(formatScheduleText12Hour('Mon 16:00-18:00, Thu 19:00-21:00', 'en')).toBe(
      'Mon 4:00 PM - 6:00 PM, Thu 7:00 PM - 9:00 PM'
    );
    expect(formatScheduleText12Hour('Wed 16:00', 'en')).toBe('Wed 4:00 PM');
    expect(formatScheduleText12Hour('Mon - Thu: 09:00 AM - 01:00 PM', 'en')).toBe(
      'Mon - Thu: 09:00 AM - 01:00 PM'
    );
  });

  it('formats Cairo ISO timestamps in 12-hour display while keeping isoToCairoDateTimeLocal 24-hour', () => {
    const iso = '2026-12-20T16:30:00.000Z'; // 18:30 Africa/Cairo (UTC+2 in Dec)
    expect(formatCairoDateTime24(iso)).toBe('2026-12-20 18:30');
    expect(isoToCairoDateTimeLocal(iso)).toBe('2026-12-20T18:30');
    expect(formatCairoDateTime(iso, 'en')).toBe('2026-12-20 6:30 PM');
    expect(formatCairoDateTime(iso, 'ar')).toBe('2026-12-20 6:30 م');
    expect(formatCairoTime12Hour(iso, 'en')).toBe('6:30 PM');
    expect(formatCairoTime12Hour(iso, 'ar')).toBe('6:30 م');
  });
});
