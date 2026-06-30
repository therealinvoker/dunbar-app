import { daysSince } from '@/lib/rhythm';

/** Compact relative label for a past timestamp, e.g. "9d ago", "3w ago", "2mo ago". */
export function formatRelative(timestampMs: number, now: number = Date.now()): string {
  const days = daysSince(timestampMs, now);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days}d ago`;
  if (days < 60) return `${Math.round(days / 7)}w ago`;
  if (days < 365) return `${Math.round(days / 30)}mo ago`;
  return `${Math.round(days / 365)}y ago`;
}

/** First-letter pair initials for an arbitrary contact name. */
export function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Cleaned display/storage form of a phone number: strip spaces and punctuation,
 * keep a single leading "+" when present. Returns '' when there are no digits.
 */
export function normalizePhone(raw: string): string {
  if (!raw) return '';
  const hasPlus = raw.trim().startsWith('+');
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

/**
 * Canonical MATCH key for identity resolution, robust to country-code
 * differences: digits only, then the last 10. So "+1 (555) 123-4567",
 * "15551234567", and "555-123-4567" all collapse to "5551234567". Returns ''
 * for fewer than 7 digits (too short to trust). Never invents a country code.
 */
export function phoneKey(raw: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.slice(-10);
}
