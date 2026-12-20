import { InvalidGoalPlan } from './plan.js';

export type AchievementMode = 'delivery' | 'recurring' | 'metric' | 'maintenance' | 'improvement' | 'research';
export type Window = { key: string; start: number; end: number };
export type Obligation = Window & { status: 'due'|'open'|'met'|'missed'|'unknown'|'exempt' };
export type AchievementRule = {
  mode: AchievementMode;
  ruleKey: string;
  windows: Window[];
  ongoing: boolean;
  dailyAt?: string;
};

const day=86400000;
const beijing=8*3600000;
export function dailyWindows(time:string,now:number,trial:boolean):Window[] {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new InvalidGoalPlan('请填写北京时间 HH:mm。');
  const [hour,minute]=time.split(':').map(Number);
  const midnight=Math.floor((now+beijing)/day)*day-beijing;
  const today=midnight+(hour*60+minute)*60000;
  const start=trial?now:today>=now?today:today+day;
  const key=(at:number)=>new Date(at+beijing).toISOString().slice(0,10);
  const tomorrow=midnight+day;
  return [{key:key(start),start,end:start<tomorrow?tomorrow:tomorrow+day}];
}

export function extendDaily(rule:AchievementRule,now:number) {
  if (!rule.dailyAt || !rule.ongoing || !rule.windows.length) return false;
  let changed=false;
  while (rule.windows.at(-1)!.start<=now) {
    const [next]=dailyWindows(rule.dailyAt,rule.windows.at(-1)!.end,false);
    rule.windows.push(next);
    changed=true;
  }
  return changed;
}

export function validateRule(rule: AchievementRule) {
  if (rule?.dailyAt!==undefined && (rule.mode!=='recurring' || !rule.ongoing ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(rule.dailyAt))) throw new InvalidGoalPlan('每日计划需要有效的北京时间。');
  if (!rule || !['delivery','recurring','metric','maintenance','improvement','research'].includes(rule.mode) ||
      typeof rule.ruleKey !== 'string' || !rule.ruleKey.trim() || typeof rule.ongoing !== 'boolean' ||
      !Array.isArray(rule.windows) || (rule.mode === 'recurring' && !rule.windows.length)) {
    throw new InvalidGoalPlan('请提供有效的达成规则和履约周期。');
  }
  const keys = new Set<string>();
  let end = -Infinity;
  for (const window of rule.windows) {
    if (typeof window?.key !== 'string' || !window.key.trim() || keys.has(window.key) ||
        !Number.isSafeInteger(window.start) || !Number.isSafeInteger(window.end) ||
        window.start < end || window.start >= window.end) {
      throw new InvalidGoalPlan('履约窗口需按时间排列，周期键唯一，区间不重叠。');
    }
    keys.add(window.key);
    end = window.end;
  }
}

// Windows are frozen UTC instants supplied by the calendar, not inferred from runs.
export function assessWindows(rule: AchievementRule, records: Obligation[], now: number) {
  validateRule(rule);
  const byKey = new Map(records.map(record => [record.key, record]));
  if (byKey.size !== records.length) throw new InvalidGoalPlan('同一期次存在多份履约记录。');
  const due = rule.windows.filter(window => window.start <= now).map(window => {
    const existing = byKey.get(window.key);
    if (existing && (existing.start !== window.start || existing.end !== window.end)) {
      throw new InvalidGoalPlan('历史窗口不可移动，请为新义务使用新的规则键。');
    }
    const status = existing?.status ?? 'due';
    return { ...window, status: now >= window.end && (status === 'due' || status === 'open')
      ? 'unknown' as const : status };
  });
  const required = due.filter(row => row.status !== 'exempt');
  const met = required.filter(row => row.status === 'met').length;
  const last = rule.windows.at(-1);
  return {
    due, required: required.length, met,
    current: due.find(row => now < row.end && (row.status === 'due' || row.status === 'open')),
    eligibleForReview: !rule.ongoing && !!last && now >= last.end && required.length > 0 && met === required.length
  };
}
