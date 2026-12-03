import type { TranslationKey } from '../i18n/translations';

export type EgyptianCarrier = 'Vodafone' | 'Etisalat (e&)' | 'Orange' | 'WE';

export interface EgyptianPhoneValidationResult {
  valid: boolean;
  cleaned: string | null;
  carrier: EgyptianCarrier | null;
  errorKey: TranslationKey | null;
}

export interface PasswordStrengthResult {
  valid: boolean;
  hasMinLength: boolean;
  hasLetter: boolean;
  hasNumber: boolean;
}

const ARABIC_DIGIT_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
};

const CARRIER_BY_PREFIX: Record<string, EgyptianCarrier> = {
  '010': 'Vodafone',
  '011': 'Etisalat (e&)',
  '012': 'Orange',
  '015': 'WE',
};

export function normalizeArabicDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGIT_MAP[ch] ?? ch);
}

/**
 * Normalizes any valid Egyptian mobile input (+20, 0020, Arabic numerals, spaces/dashes)
 * to its canonical 11-digit local key (`01XXXXXXXXX`) for exact matching, or `null` if invalid.
 */
export function normalizeEgyptianMobileKey(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;

  const compact = normalizeArabicDigits(trimmed).replace(/[\s\-().]+/g, '');
  if (/^01[0125]\d{8}$/.test(compact)) {
    return compact;
  }
  if (/^\+201[0125]\d{8}$/.test(compact)) {
    return `0${compact.slice(3)}`;
  }
  if (/^00201[0125]\d{8}$/.test(compact)) {
    return `0${compact.slice(4)}`;
  }
  return null;
}

/**
 * Validates authentic Egyptian mobile numbers:
 *  - Local format: 010 / 011 / 012 / 015 + 8 digits (11 digits total)
 *  - International format: +2010... / +2011... / +2012... / +2015... or 00201...
 *  - Normalizes Arabic-Indic numerals and ignores spaces, hyphens, or parentheses.
 */
export function validateEgyptianMobilePhone(
  raw: string | null | undefined,
  options: { required?: boolean } = {}
): EgyptianPhoneValidationResult {
  const { required = false } = options;
  const trimmed = (raw ?? '').trim();

  if (!trimmed) {
    if (required) {
      return {
        valid: false,
        cleaned: null,
        carrier: null,
        errorKey: 'errEgyptianPhoneRequired',
      };
    }
    return {
      valid: true,
      cleaned: null,
      carrier: null,
      errorKey: null,
    };
  }

  const ascii = normalizeArabicDigits(trimmed);
  const compact = ascii.replace(/[\s\-()]+/g, '');

  if (/^(01[0125]\d{8}|(?:\+20|0020)1[0125]\d{8})$/.test(compact)) {
    const localPrefix = compact.startsWith('+20')
      ? `0${compact.slice(3, 5)}`
      : compact.startsWith('0020')
        ? `0${compact.slice(4, 6)}`
        : compact.slice(0, 3);

    return {
      valid: true,
      cleaned: trimmed,
      carrier: CARRIER_BY_PREFIX[localPrefix] ?? null,
      errorKey: null,
    };
  }

  return {
    valid: false,
    cleaned: null,
    carrier: null,
    errorKey: 'errInvalidEgyptianPhone',
  };
}

export function validateStrongPassword(password: string): PasswordStrengthResult {
  const hasMinLength = password.length >= 8;
  const hasLetter = /[A-Za-z]/.test(password);
  const hasNumber = /\d/.test(password);

  return {
    valid: hasMinLength && hasLetter && hasNumber,
    hasMinLength,
    hasLetter,
    hasNumber,
  };
}
