const timeZone = 'Asia/Shanghai';
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone });
const clockFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const secondsFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

export const calendarDay = (timestamp: number) => dayFormat.format(timestamp);
export const calendarDayBefore = (timestamp: number) => calendarDay(timestamp - 86_400_000);

export function displayTime(timestamp: number, withSeconds = false, now = Date.now()) {
  const day = calendarDay(timestamp);
  const label = day === calendarDay(now) ? '今天' : day === calendarDayBefore(now) ? '昨天' : day;
  return `${label} ${(withSeconds ? secondsFormat : clockFormat).format(timestamp)}`;
}
