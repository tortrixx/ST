import { addDaysYmd, diffCalendarDays, parseYmd } from './time';
import type { IntervalUnit, LunarDate, YmdString } from './types';

export const MIN_LUNAR_YEAR = 1900;
export const MAX_LUNAR_YEAR = 2100;
const LUNAR_BASE_SOLAR_YMD: YmdString = '1900-01-31';

/**
 * 1900-2100 Chinese lunar calendar bit-table (201 entries, verified 0-error against GB/T 33661 / ICU).
 * Bits 0..3: leap month index (0 = no leap month, 1..12 = leap month)
 * Bit 16 (0x10000): leap month length (1 = 30 days, 0 = 29 days)
 * Bits 15..4 (0x10000 >> m for m=1..12): month m length (1 = 30 days, 0 = 29 days)
 */
export const LUNAR_INFO: readonly number[] = [
  0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2, // 1900-1909
  0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x18da3, 0x095b0, 0x14977, // 1910-1919
  0x04970, 0x0a4b0, 0x1b0b6, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970, // 1920-1929
  0x06566, 0x0d4a0, 0x0ea50, 0x16a95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950, // 1930-1939
  0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557, // 1940-1949
  0x06ca0, 0x0b550, 0x15355, 0x04db0, 0x025b0, 0x18573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0, // 1950-1959
  0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0, // 1960-1969
  0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b6a0, 0x195a6, // 1970-1979
  0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x1ad47, 0x0ab60, 0x09570, // 1980-1989
  0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096e5, 0x092e0, // 1990-1999
  0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5, // 2000-2009
  0x0a950, 0x0b4a0, 0x0bca4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x05270, 0x0a930, // 2010-2019
  0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4f0, 0x05260, 0x0ea65, 0x0d520, // 2020-2029
  0x0daa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45, // 2030-2039
  0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0, // 2040-2049
  0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0, // 2050-2059
  0x092e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4, // 2060-2069
  0x092d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0, // 2070-2079
  0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160, // 2080-2089
  0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0, 0x0d150, 0x0f252, // 2090-2099
  0x0d520, // 2100
];

const GAN = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
const ZHI = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;
const LUNAR_MONTHS = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'] as const;
const LUNAR_DAYS = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
] as const;

function assertLunarYear(year: number): number {
  if (!Number.isInteger(year) || year < MIN_LUNAR_YEAR || year > MAX_LUNAR_YEAR) {
    throw new RangeError(`Lunar year out of supported range (${MIN_LUNAR_YEAR}-${MAX_LUNAR_YEAR}): ${year}`);
  }
  return LUNAR_INFO[year - MIN_LUNAR_YEAR];
}

export function leapMonth(year: number): number {
  return assertLunarYear(year) & 0xf;
}

export function leapDays(year: number): number {
  if (leapMonth(year) === 0) return 0;
  return (assertLunarYear(year) & 0x10000) !== 0 ? 30 : 29;
}

export function lunarMonthDays(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Invalid lunar month: ${month}`);
  }
  return (assertLunarYear(year) & (0x10000 >> month)) !== 0 ? 30 : 29;
}

export function lunarYearDays(year: number): number {
  const code = assertLunarYear(year);
  let sum = 348;
  for (let bit = 0x8000; bit > 0x8; bit >>= 1) {
    if ((code & bit) !== 0) sum += 1;
  }
  return sum + leapDays(year);
}

export function buildLunarDate(year: number, month: number, day: number, isLeap: boolean): LunarDate {
  const ganIndex = (((year - 4) % 10) + 10) % 10;
  const zhiIndex = (((year - 4) % 12) + 12) % 12;
  const yearStr = `${GAN[ganIndex]}${ZHI[zhiIndex]}年`;
  const monthStr = `${isLeap ? '闰' : ''}${LUNAR_MONTHS[month - 1]}月`;
  const dayStr = LUNAR_DAYS[day - 1];
  return {
    year,
    month,
    day,
    isLeap,
    yearStr,
    monthStr,
    dayStr,
    fullStr: `${yearStr}${monthStr}${dayStr}`,
  };
}

export function formatLunarDate(lunar: Pick<LunarDate, 'fullStr'>): string {
  return lunar.fullStr;
}

export function solarToLunar(ymd: YmdString): LunarDate | null {
  const { year } = parseYmd(ymd);
  if (year < MIN_LUNAR_YEAR || year > MAX_LUNAR_YEAR) return null;

  let offset = diffCalendarDays(LUNAR_BASE_SOLAR_YMD, ymd);
  if (offset < 0) return null;

  let lunarYear = MIN_LUNAR_YEAR;
  let temp = 0;
  for (; lunarYear <= MAX_LUNAR_YEAR && offset > 0; lunarYear++) {
    temp = lunarYearDays(lunarYear);
    offset -= temp;
  }
  if (offset < 0) {
    offset += temp;
    lunarYear--;
  }
  if (lunarYear > MAX_LUNAR_YEAR) return null;

  let lunarMonth = 1;
  const leap = leapMonth(lunarYear);
  let isLeap = false;

  for (; lunarMonth < 13 && offset > 0; lunarMonth++) {
    if (leap > 0 && lunarMonth === leap + 1 && !isLeap) {
      --lunarMonth;
      isLeap = true;
      temp = leapDays(lunarYear);
    } else {
      temp = lunarMonthDays(lunarYear, lunarMonth);
    }

    if (isLeap && lunarMonth === leap + 1) {
      isLeap = false;
    }
    offset -= temp;
  }

  if (offset === 0 && leap > 0 && lunarMonth === leap + 1) {
    if (isLeap) {
      isLeap = false;
    } else {
      isLeap = true;
      --lunarMonth;
    }
  }

  if (offset < 0) {
    offset += temp;
    --lunarMonth;
  }

  const lunarDay = offset + 1;
  return buildLunarDate(lunarYear, lunarMonth, lunarDay, isLeap);
}

export function lunarToSolar(input: {
  year: number;
  month: number;
  day: number;
  isLeap?: boolean;
}): YmdString | null {
  const { year, month, day } = input;
  const isLeap = Boolean(input.isLeap);
  if (
    !Number.isInteger(year) ||
    year < MIN_LUNAR_YEAR ||
    year > MAX_LUNAR_YEAR ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(day) ||
    day < 1
  ) {
    return null;
  }

  const leap = leapMonth(year);
  if (isLeap && leap !== month) return null;

  const maxDay = isLeap ? leapDays(year) : lunarMonthDays(year, month);
  if (day > maxDay) return null;

  let offset = 0;
  for (let y = MIN_LUNAR_YEAR; y < year; y++) {
    offset += lunarYearDays(y);
  }

  for (let m = 1; m < month; m++) {
    offset += lunarMonthDays(year, m);
    if (leap === m) {
      offset += leapDays(year);
    }
  }

  if (isLeap) {
    offset += lunarMonthDays(year, month);
  }

  offset += day - 1;
  return addDaysYmd(LUNAR_BASE_SOLAR_YMD, offset);
}

export function addLunarPeriod(
  lunar: { year: number; month: number; day: number; isLeap: boolean },
  intervalValue: number,
  intervalUnit: IntervalUnit,
): LunarDate | null {
  if (!Number.isInteger(intervalValue) || intervalValue < 0) {
    throw new RangeError(`Invalid intervalValue: ${intervalValue}`);
  }

  if (intervalUnit === 'day') {
    const solar = lunarToSolar(lunar);
    if (!solar) return null;
    return solarToLunar(addDaysYmd(solar, intervalValue));
  }

  if (lunar.year < MIN_LUNAR_YEAR || lunar.year > MAX_LUNAR_YEAR) return null;
  if (lunar.isLeap && leapMonth(lunar.year) !== lunar.month) return null;

  if (intervalUnit === 'month') {
    // Walk the real lunar month sequence: regular m -> leap m (if any) -> regular m+1. Using
    // 12-months-per-year arithmetic would skip leap months.
    let position = { year: lunar.year, month: lunar.month, isLeap: lunar.isLeap };
    for (let step = 0; step < intervalValue; step++) {
      const leap = leapMonth(position.year);
      if (position.isLeap) {
        if (position.month === 12) {
          if (position.year + 1 > MAX_LUNAR_YEAR) return null;
          position = { year: position.year + 1, month: 1, isLeap: false };
        } else {
          position = { year: position.year, month: position.month + 1, isLeap: false };
        }
      } else if (leap > 0 && position.month === leap) {
        position = { year: position.year, month: position.month, isLeap: true };
      } else if (position.month === 12) {
        if (position.year + 1 > MAX_LUNAR_YEAR) return null;
        position = { year: position.year + 1, month: 1, isLeap: false };
      } else {
        position = { year: position.year, month: position.month + 1, isLeap: false };
      }
    }
    const maxDay = position.isLeap
      ? leapDays(position.year)
      : lunarMonthDays(position.year, position.month);
    return buildLunarDate(position.year, position.month, Math.min(lunar.day, maxDay), position.isLeap);
  }

  // Remaining case: intervalUnit === 'year'
  const targetYear = lunar.year + intervalValue;
  const targetMonth = lunar.month;
  if (targetYear < MIN_LUNAR_YEAR || targetYear > MAX_LUNAR_YEAR) return null;
  const targetIsLeap = lunar.isLeap && leapMonth(targetYear) === targetMonth;

  const maxDay = targetIsLeap ? leapDays(targetYear) : lunarMonthDays(targetYear, targetMonth);
  const targetDay = Math.min(lunar.day, maxDay);
  return buildLunarDate(targetYear, targetMonth, targetDay, targetIsLeap);
}
