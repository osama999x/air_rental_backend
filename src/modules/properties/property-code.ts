export const PROPERTY_CODE_START = 1000;
export const PROPERTY_CODE_SEQUENCE = 'property_visible_code_seq';

export function formatVisibleCode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < PROPERTY_CODE_START) {
    throw new Error('INVALID_PROPERTY_SEQUENCE');
  }
  return `R-${sequence}`;
}

export function parseVisibleCode(code: string | null | undefined): number | null {
  const match = /^R-(\d+)$/.exec(String(code || '').trim());
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isInteger(value) ? value : null;
}

export function estimateNextCode(lastIssued: number | null): string {
  if (lastIssued == null || lastIssued < PROPERTY_CODE_START) {
    return formatVisibleCode(PROPERTY_CODE_START);
  }
  return formatVisibleCode(lastIssued + 1);
}
