export const requirementCreatedCutoff = Date.parse(process.env.EVERBRUSH_REQUIREMENT_BEFORE ?? '') || 0;

export function isHistoricalRequirement(source?: { createdAt?: number | null }) {
  return !!source?.createdAt && source.createdAt < requirementCreatedCutoff;
}
