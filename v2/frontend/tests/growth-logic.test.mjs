import assert from "node:assert/strict";
import { buildSeries, measure, signalFor, monthTotal, yearTotal, rate, lineAssessment, monthRange, closingDays } from "../js/growth-logic.js";

const row = (date, code, total, extra = {}) => ({ metric_date: date, user_id: code, ord_pv: 0, max_pv: total, min_pv: 0, ...extra });

// 마감일·월 범위
assert.deepEqual(closingDays("2026-02"), [8, 15, 23, 28]);
assert.deepEqual(closingDays("2028-02"), [8, 15, 23, 29]); // 윤년
assert.deepEqual(monthRange("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
assert.deepEqual(monthRange("2027-01", "2026-12"), []);

// 당일 증가액: 회차 첫날(1·9·16·24일)은 누적값 그대로, 나머지는 전날과의 차이. 전날이 없으면 null.
let s = buildSeries([row("2026-12-01", "A", 100), row("2026-12-02", "A", 250), row("2026-12-09", "A", 40), row("2026-12-11", "A", 90)]);
assert.equal(measure(s, "2026-12", 1, "A", "daily"), 100);
assert.equal(measure(s, "2026-12", 2, "A", "daily"), 150);
assert.equal(measure(s, "2026-12", 9, "A", "daily"), 40);
assert.equal(measure(s, "2026-12", 11, "A", "daily"), null); // 10일 기록 없음
assert.equal(measure(s, "2026-12", 11, "A", "growth"), 90);

// 매출 변화(일별): 직전 3개월 같은 날짜 증가액 평균과 비교. 최소 2개월.
const days = (month, d1, d2) => [row(`${month}-01`, "A", d1), row(`${month}-02`, "A", d1 + d2)];
s = buildSeries([...days("2026-09", 100000, 200000), ...days("2026-10", 100000, 200000), ...days("2026-11", 100000, 200000), ...days("2026-12", 100000, 600000)]);
let sig = signalFor(s, "2026-12-02", "A");
assert.equal(sig.current, 600000);
assert.equal(sig.average, 200000);
assert.equal(sig.count, 3);
assert.equal(sig.direction, "up"); // +200%, +40만 → 기준 충족
s = buildSeries([...days("2026-11", 100000, 1000000), ...days("2026-10", 100000, 1000000), ...days("2026-12", 100000, 200000)]);
sig = signalFor(s, "2026-12-02", "A");
assert.equal(sig.direction, "down"); // -80%, -80만
assert.equal(sig.reason, "2개월 기준 · 참고 비교");
s = buildSeries([...days("2026-11", 100000, 200000), ...days("2026-12", 100000, 600000)]);
assert.equal(signalFor(s, "2026-12-02", "A").direction, "");
assert.match(signalFor(s, "2026-12-02", "A").reason, /자료 부족/);
// 작은 변화는 차이율이 커도 표시하지 않는다(차액 기준).
s = buildSeries([...days("2026-09", 1000, 1000), ...days("2026-10", 1000, 1000), ...days("2026-11", 1000, 1000), ...days("2026-12", 1000, 5000)]);
assert.equal(signalFor(s, "2026-12-02", "A").direction, "");
// 미리보기 값은 실제값으로 쓰지 않는다.
s = buildSeries([...days("2026-10", 100000, 200000), ...days("2026-11", 100000, 200000), ...days("2026-12", 100000, 600000)], null, { provisional: new Set(["2026-12-02|A"]) });
assert.match(signalFor(s, "2026-12-02", "A").reason, /미리보기/);
// 성장 모드: 같은 날짜 누적값 비교, 기본 40% · 15만.
s = buildSeries([row("2026-10-05", "A", 1000000), row("2026-11-05", "A", 1000000), row("2026-12-05", "A", 1500000)]);
assert.equal(signalFor(s, "2026-12-05", "A", { mode: "growth" }).direction, "up");
assert.equal(signalFor(s, "2026-12-05", "A", { mode: "growth", percent: 60 }).direction, "");
// 년별: 전년도 같은 날짜 하나와 비교.
s = buildSeries([row("2025-12-05", "A", 1000000), row("2026-12-05", "A", 500000)]);
assert.equal(signalFor(s, "2026-12-05", "A", { mode: "yearly" }).direction, "down");

// 월합계: 네 번 최종마감이 다 있어야 숫자. 새 규칙(11/23~)은 최종마감 기록, 그 전은 다음 날 일반 기록.
const finals = [row("2026-12-08", "A", 10), row("2026-12-15", "A", 20), row("2026-12-23", "A", 30), row("2026-12-31", "A", 40)];
s = buildSeries([], finals);
assert.equal(monthTotal(s, "2026-12", "A"), 100);
s = buildSeries([], finals.slice(0, 3));
assert.equal(monthTotal(s, "2026-12", "A"), null);
s = buildSeries([row("2026-11-09", "A", 5), row("2026-11-16", "A", 6)], [row("2026-11-23", "A", 7), row("2026-11-30", "A", 8)]);
assert.equal(monthTotal(s, "2026-11", "A"), 26); // 8·15일은 다음 날 기록, 23·30일은 최종마감 기록
s = buildSeries([row("2026-11-24", "A", 999)], null); // 최종마감 기록이 없는 DB: 이전 규칙
assert.equal(s.close("2026-11-23", "A"), 999);
assert.equal(yearTotal(buildSeries([], finals), "2026", "A"), null); // 12개월이 다 없으면 null

// 증감률
assert.equal(rate(110, 100), "+10.0%");
assert.equal(rate(90, 100), "-10.0%");
assert.equal(rate(null, 100), "—");
assert.equal(rate(0, 0), "0.0%");
assert.equal(rate(5, 0), "비율 미산출");

// 회선 유지: DT1 GD2 RD4 ED5 DD7 SDD8 CDD9, 미수집(null)·회원·PM은 판단 안 함.
assert.equal(lineAssessment(3, "RD").short, true);
assert.equal(lineAssessment(4, "rd").short, false);
assert.equal(lineAssessment(null, "RD").short, false);
assert.equal(lineAssessment(0, "회원").short, false);
assert.equal(lineAssessment(1, "GD").required, 2);

console.log("Growth logic tests passed.");
