// 기록 탭의 성장 분석·매출 변화 색상·회선 유지 판정 계산.
// 파트너 사장님 "매출 기록실"(daily-sales-ledger 1.3.6.12)의 운영 규칙을 그대로 옮겼다
// (원본: lib/sales-signals.ts, lib/growth.ts, lib/circuits.ts, 01-기능설명서 3장).
// 값은 우리 기록의 코드별 총실적(본인+대+소) = 매출 기록실의 "그룹실적"과 같은 값이다(12/8 최종마감 4건 원 단위 일치 확인).
// 화면·네트워크와 떨어진 순수 함수만 둔다(tests/growth-logic.test.mjs).

import { FINAL_RULE_START, nextDate } from "./records-logic.js?v=20261213-12";

export const CLOSING_DAYS_START = [1, 9, 16, 24]; // 회차 첫날: 이날의 당일 증가액은 누적값 자체
export const LINE_REQUIREMENTS = { DT: 1, GD: 2, RD: 4, ED: 5, DD: 7, SDD: 8, CDD: 9 }; // 회원·PM·IM은 기준 없음
export const DAILY_RULE = "(|차이율| ≥ 70% 이고 |차액| ≥ 30만) 또는 (차이율 ≥ 100% 이고 차액 ≥ 15만)";
export const GROWTH_DEFAULTS = { months: 3, percent: 40, minimum: 150000 };

const pad = (n) => String(n).padStart(2, "0");

export function lastDay(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

// 마감일 = 8 · 15 · 23 · 그달 말일
export function closingDays(month) {
  return [8, 15, 23, lastDay(month)];
}

export function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

// from~to(포함) 월 목록. 60개월까지(매출 기록실과 같은 상한).
export function monthRange(from, to) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(from || "") || !/^\d{4}-(0[1-9]|1[0-2])$/.test(to || "") || from > to) return [];
  const out = [];
  for (let m = from; m <= to && out.length < 60; m = shiftMonth(m, 1)) out.push(m);
  return out;
}

const totalOf = (row) => Number(row.ord_pv || 0) + Number(row.max_pv || 0) + Number(row.min_pv || 0);

// 우리 기록 줄을 "날짜|코드 → 값"으로 바꾼다.
//  daily: 그날 일반 기록(저녁 18~24시).
//  close: 그 마감일의 최종마감. 새 규칙(FINAL_RULE_START~)은 최종마감 기록(record_kind='final'),
//         그 전 마감일은 이전 규칙대로 다음 날 일반 기록. 최종마감 기록이 없는 DB(finalRows=null)도 이전 규칙.
// provisional(Set "날짜|코드")에 든 값은 미리보기라 실제값으로 쓰지 않는다(매출 기록실의 추정값 제외와 같은 취급).
export function buildSeries(dailyRows, finalRows = null, { pick = totalOf, provisional = new Set() } = {}) {
  const daily = new Map();
  for (const row of dailyRows || []) {
    const key = `${row.metric_date}|${row.user_id}`;
    if (!provisional.has(key)) daily.set(key, pick(row));
  }
  const finals = new Map((finalRows || []).map((row) => [`${row.metric_date}|${row.user_id}`, pick(row)]));
  const close = (date, code) => {
    if (finalRows && date >= FINAL_RULE_START) return finals.has(`${date}|${code}`) ? finals.get(`${date}|${code}`) : null;
    const next = daily.get(`${nextDate(date)}|${code}`);
    return next == null ? null : next;
  };
  return {
    daily: (date, code) => (daily.has(`${date}|${code}`) ? daily.get(`${date}|${code}`) : null),
    close,
  };
}

const dateOf = (month, day) => `${month}-${pad(day)}`;

// 그날 실제 누적값(없거나 그 달에 없는 날이면 null).
export function actual(series, month, day, code) {
  if (day > lastDay(month)) return null;
  return series.daily(dateOf(month, day), code);
}

// mode 'daily': 당일 증가액 = 누적(d) - 누적(d-1), 단 1·9·16·24일은 누적(d) 그대로. 'growth'·'yearly': 누적값 그대로.
export function measure(series, month, day, code, mode) {
  const now = actual(series, month, day, code);
  if (now === null || mode !== "daily" || CLOSING_DAYS_START.includes(day)) return now;
  const prev = actual(series, month, day - 1, code);
  return prev === null ? null : now - prev;
}

// 매출 변화 판정. 결과 direction: 'up'(연한 핑크) / 'down'(연한 파랑) / ''(표시 안 함), reason은 판단 근거 문장.
//  daily : 직전 N개월(기본 3) 같은 날짜 당일 증가액 평균과 비교, 최소 2개월. 기준은 DAILY_RULE 고정.
//  growth: 같은 날짜 누적값의 직전 N개월(3 또는 6) 평균과 비교, 최소 2개월. 기준은 percent·minimum(기본 40%·15만).
//  yearly: 전년도 같은 달·같은 날짜 누적값 1개와 비교.
export function signalFor(series, date, code, options = {}) {
  const mode = options.mode || "daily";
  const months = options.months || 3;
  const percent = options.percent ?? GROWTH_DEFAULTS.percent;
  const minimum = options.minimum ?? GROWTH_DEFAULTS.minimum;
  const month = date.slice(0, 7);
  const day = Number(date.slice(8));
  const result = { date, code, current: null, average: null, difference: null, percent: null, count: 0, direction: "", reason: "", history: [] };
  if (!code) return { ...result, reason: "회원번호가 없어 비교하지 않습니다." };
  if (series.daily(date, code) === null) return { ...result, reason: "현재 기록이 없거나 미리보기 값이라 비교하지 않습니다." };
  result.current = measure(series, month, day, code, mode);
  if (result.current === null) return { ...result, reason: "현재 값 또는 전날 값이 없어 비교하지 않습니다." };
  const from = mode === "yearly" ? 12 : 1;
  const to = mode === "yearly" ? 12 : months;
  for (let offset = from; offset <= to; offset++) {
    const m = shiftMonth(month, -offset);
    const v = measure(series, m, day, code, mode);
    if (v !== null) result.history.push({ month: m, value: v });
  }
  result.count = result.history.length;
  const required = mode === "yearly" ? 1 : 2;
  if (result.count < required) {
    result.reason = mode === "yearly" ? "전년도 같은 날짜의 기록이 없어 비교하지 않습니다." : `비교 자료 부족 · ${result.count}개월 / 최소 ${required}개월 필요`;
    return result;
  }
  result.average = result.history.reduce((s, x) => s + x.value, 0) / result.count;
  result.difference = result.current - result.average;
  if (result.average <= 0) return { ...result, reason: "과거 평균이 0 이하라 비율을 판단하지 않습니다." };
  result.percent = (result.difference / result.average) * 100;
  const match = mode === "daily"
    ? (Math.abs(result.percent) >= 70 && Math.abs(result.difference) >= 300000) || (result.percent >= 100 && result.difference >= 150000)
    : Math.abs(result.percent) >= percent && Math.abs(result.difference) >= minimum;
  result.direction = match ? (result.difference < 0 ? "down" : "up") : "";
  result.reason = mode !== "yearly" && result.count === 2 ? "2개월 기준 · 참고 비교" : match ? "변화 표시 기준 충족" : "변화 표시 기준 미만";
  return result;
}

// 코드 월합계 = 그달 네 번 최종마감의 합. 넷 다 있어야 숫자, 하나라도 없으면 null(부분 합계를 완성된 합계로 보이지 않는다).
export function monthTotal(series, month, code) {
  const values = closingDays(month).map((day) => series.close(dateOf(month, day), code));
  return values.every((v) => v !== null) ? values.reduce((s, v) => s + v, 0) : null;
}

// 코드 연합계 = 1~12월 월합계의 합. 12개월이 다 있어야 숫자.
export function yearTotal(series, year, code) {
  const values = Array.from({ length: 12 }, (_, i) => monthTotal(series, `${year}-${pad(i + 1)}`, code));
  return values.every((v) => v !== null) ? values.reduce((s, v) => s + v, 0) : null;
}

// 증감률 표시: 소수 1자리. 비교 자료가 없으면 "—", 기준 0·현재 0은 0.0%, 기준이 0 이하면 "비율 미산출".
export function rate(current, previous) {
  if (current === null || current === undefined || previous === null || previous === undefined) return "—";
  if (previous <= 0) return previous === 0 && current === 0 ? "0.0%" : "비율 미산출";
  return `${current >= previous ? "+" : ""}${(((current - previous) / previous) * 100).toFixed(1)}%`;
}

// 회선 유지 판정: 실제 회선 기록이 있고(미수집 null은 판단하지 않음) 직급 기준이 있을 때 count < 기준이면 부족.
export function lineAssessment(count, rank) {
  const key = String(rank || "").trim().toUpperCase();
  const required = LINE_REQUIREMENTS[key];
  return { rank: key || null, required: required ?? null, short: count !== null && count !== undefined && required !== undefined && Number(count) < required };
}

// 그래프·표용: 월별 마감차수(1~4차) 값과 월합계.
export function monthClosings(series, month, code) {
  return closingDays(month).map((day) => series.close(dateOf(month, day), code));
}
