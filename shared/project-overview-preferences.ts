export const preferenceKinds = ['hidden', 'follow', 'dismissed-decisions'] as const;
export type PreferenceKind = typeof preferenceKinds[number];
export type OverviewPreference = { kind: PreferenceKind; title: string; selected: boolean };
