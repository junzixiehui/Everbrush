export const requirementCreatedCutoff = Date.parse('2026-01-01T00:00:00+08:00');

export function isHistoricalRequirement(source?: { createdAt?: number | null }) {
  return !!source?.createdAt && source.createdAt < requirementCreatedCutoff;
}
