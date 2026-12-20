export const scheduleFrequencies = { daily: '每天', weekdays: '工作日', weekly: '每周' } as const;
export const scheduleTimeLabels = { 'Asia/Shanghai': '北京时间', UTC: '协调世界时' } as const;
export const scheduleDays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export type ScheduleTime = {
  frequency: keyof typeof scheduleFrequencies; localTime: string;
  weekday: number | null; timezone: keyof typeof scheduleTimeLabels;
};
const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

export function upcomingSchedule(schedule: ScheduleTime, after: number, count = 3) {
  const offset = schedule.timezone === 'Asia/Shanghai' ? 8 * hourMs : 0;
  const local = new Date(after + offset);
  const [hour, minute] = schedule.localTime.split(':').map(Number);
  let slot = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute);
  const upcoming: number[] = [];
  while (upcoming.length < count) {
    const weekday = new Date(slot).getUTCDay();
    const matches = schedule.frequency === 'daily' || (schedule.frequency === 'weekdays' && weekday >= 1 && weekday <= 5)
      || (schedule.frequency === 'weekly' && weekday === schedule.weekday);
    if (matches && slot - offset > after) upcoming.push(slot - offset);
    slot += dayMs;
  }
  return upcoming;
}
