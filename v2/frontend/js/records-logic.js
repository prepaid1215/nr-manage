import { maskNo, sameNo } from "./member-no.js?v=20261213-11";
// 차수 마감일: 8일 · 15일 · 23일 · 말일
export function closingRound(dateText) {
  const [year, month, day] = String(dateText || "").split("-").map(Number);
  if (!year || !month || !day) return 0;
  const lastDay = new Date(year, month, 0).getDate();
  if (day === 8) return 1;
  if (day === 15) return 2;
  if (day === 23) return 3;
  if (day === lastDay) return 4;
  return 0;
}

// 전날(이전 기록일) 대비 증감을 코드 단위로 붙인다. 이전 값이 없으면 null.
export function withDeltas(rows, previousRows) {
  const before = new Map((previousRows || []).map((row) => [String(row.user_id), row]));
  const diff = (now, old) => (now == null || old == null ? null : Number(now) - Number(old));
  return rows.map((row) => {
    const old = before.get(String(row.user_id));
    return {
      ...row,
      d_max: old ? diff(row.max_pv, old.max_pv) : null,
      d_min: old ? diff(row.min_pv, old.min_pv) : null,
      d_real: old ? diff(row.real_lines, old.real_lines) : null,
    };
  });
}

const csvCell = (value) => {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// 한 사람은 본코드와 바로 뒤 두 번호(서브1·서브2) 3개 코드다(이름이 같고 번호가 이어짐).
// 기록 표에는 계보 구조가 없어서 번호와 이름으로 묶는다. 묶이지 않는 코드는 "단독".
export function labelCodes(rows) {
  const byId = new Map(rows.map((row) => [String(row.user_id), row]));
  const labels = new Map();
  const ids = [...byId.keys()].sort((a, b) => Number(a) - Number(b));
  for (const id of ids) {
    if (labels.has(id)) continue;
    const a = String(Number(id) + 1);
    const b = String(Number(id) + 2);
    const name = byId.get(id).user_name;
    if (byId.has(a) && byId.has(b) && !labels.has(a) && !labels.has(b) && name && byId.get(a).user_name === name && byId.get(b).user_name === name) {
      labels.set(id, "본");
      labels.set(a, "서브1");
      labels.set(b, "서브2");
    }
  }
  for (const id of ids) if (!labels.has(id)) labels.set(id, "단독");
  return labels;
}

// 코드별 줄을 사람 단위(본·서브1·서브2)로 묶는다. 묶이지 않는 코드는 singles에 둔다.
export function groupPeople(rows) {
  const labels = labelCodes(rows);
  const byId = new Map(rows.map((row) => [String(row.user_id), row]));
  const people = [];
  const singles = [];
  for (const row of rows) {
    const id = String(row.user_id);
    const label = labels.get(id);
    if (label === "본") {
      people.push({ code: id, name: row.user_name, rank: row.rank_name, main: row, s1: byId.get(String(Number(id) + 1)), s2: byId.get(String(Number(id) + 2)) });
    } else if (label === "단독") {
      singles.push(row);
    }
  }
  return { people, singles };
}

// 날짜별 표의 사람 순서: 한 칸 앞/뒤로 옮기기, 끌어다 놓기(놓은 자리 앞/뒤로 들어감).
export function moveCode(codes, code, delta) {
  const from = codes.indexOf(code);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= codes.length) return codes.slice();
  const next = codes.slice();
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
export function dropCode(codes, from, target) {
  const i = codes.indexOf(from);
  const j = codes.indexOf(target);
  if (i < 0 || j < 0 || i === j) return codes.slice();
  const next = codes.filter((code) => code !== from);
  next.splice(j, 0, from);
  return next;
}

export const personValue = (obj, path) => path.split(".").reduce((value, key) => (value == null ? value : value[key]), obj);

// 한 사람이 한 줄: 서브1·서브2 각각의 대실적·소실적·회선수와 이전 기록일 대비 증감.
// 본코드 칸은 항상 포함하고(엑셀에서 숨기면 됨), 묶이지 않은 단독 코드는 본코드 칸에 넣는다.
export function toPeopleCsv(people, singles, date, account) {
  const part = (row) => (row ? [row.user_id, row.max_pv, row.min_pv, row.real_lines] : ["", "", "", ""]);
  const delta = (row) => (row ? [row.d_max, row.d_min, row.d_real] : ["", "", ""]);
  const header = [
    "날짜", "계정", "이름", "직급", "형태",
    "본코드", "본대실적", "본소실적", "본회선",
    "서브1코드", "서브1대실적", "서브1소실적", "서브1회선",
    "서브2코드", "서브2대실적", "서브2소실적", "서브2회선",
    "서브1대실적증감", "서브1소실적증감", "서브1회선증감",
    "서브2대실적증감", "서브2소실적증감", "서브2회선증감",
  ];
  const blank = (count) => Array(count).fill("");
  const lines = [
    ...people.map((p) => [date, account, p.name, p.rank, "사람", ...part(p.main), ...part(p.s1), ...part(p.s2), ...delta(p.s1), ...delta(p.s2)]),
    ...singles.map((row) => [date, account, row.user_name, row.rank_name, "단독코드", ...part(row), ...blank(14)]),
  ].map((cells) => cells.map(csvCell).join(","));
  return "\uFEFF" + [header.join(","), ...lines].join("\r\n");
}

// ---- 날짜별 보기(사람마다 서브1·서브2 두 칸, 세로는 날짜) ----
export const GRID_METRICS = [
  ["total", "총실적 (본인+대+소)"],
  ["max_pv", "대실적"],
  ["min_pv", "소실적"],
  ["real_lines", "회선수"],
];

export function monthDates(monthText) {
  const [year, month] = String(monthText || "").split("-").map(Number);
  if (!year || !month) return [];
  const last = new Date(year, month, 0).getDate();
  return Array.from({ length: last }, (_, i) => `${year}-${String(month).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`);
}

// 값이 없으면 null(수집 안 됨). 실제 0은 0으로 둔다.
export function gridValue(row, metric) {
  if (!row) return null;
  if (metric === "total") return Number(row.ord_pv || 0) + Number(row.max_pv || 0) + Number(row.min_pv || 0);
  const value = row[metric];
  return value == null ? null : Number(value);
}

// people: [{ code, name, s1, s2 }] (s1·s2는 코드 번호 문자열). rows: 기록 줄들.
// 결과: 날짜마다 { date, round, cells: [사람1 서브1, 사람1 서브2, 사람2 서브1, ...] }
export function nextDate(dateText) {
  const [year, month, day] = String(dateText).split("-").map(Number);
  const next = new Date(year, month - 1, day + 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
}

// 최종마감 기록 규칙(RUN_053)이 시작된 마감일. 이 마감일부터는 "마감 다음날 0~6시 수집"으로 만든 최종마감 기록만 쓰고
// (그 시간대에 수집이 없으면 비운다), 그 전 마감일은 이전 규칙(다음 날 기록)을 그대로 보여 준다.
// 2026-11-23(3차) 마감의 새벽 시간대는 규칙을 정하기 전에 지나갔으므로, 오늘 값이 3차 최종으로 보이지 않게 이 날부터 적용한다.
export const FINAL_RULE_START = "2026-11-23";

// 마감일 줄 바로 아래에 "최종마감N차" 줄(final: true)을 하나 더 둔다.
// finalRows(최종마감 기록, record_kind='final')가 있으면 규칙 시작일 이후의 마감일은 그 기록만 쓰고 없으면 null.
// finalRows가 null(RUN_053 적용 전)이거나 규칙 시작일 이전 마감일은 이전 규칙대로 다음 날의 일반 기록을 쓴다.
export function buildGrid(rows, people, dates, metric, finalRows = null) {
  const keyed = (list) => new Map(list.map((row) => [`${row.metric_date}|${row.user_id}`, row]));
  const byKey = keyed(rows);
  const finalByKey = finalRows ? keyed(finalRows) : null;
  const cellsFrom = (map, date) => people.flatMap((p) => [p.s1, p.s2].map((code) => gridValue(code ? map.get(`${date}|${code}`) : null, metric)));
  return dates.flatMap((date) => {
    const round = closingRound(date);
    const line = { date, round, cells: cellsFrom(byKey, date) };
    if (!round) return [line];
    const strict = finalByKey && date >= FINAL_RULE_START;
    return [line, { date, round, final: true, strict: Boolean(strict), cells: strict ? cellsFrom(finalByKey, date) : cellsFrom(byKey, nextDate(date)) }];
  });
}

// 주차 요약: 마감일(8·15·23일·말일)마다 한 주차. 1주차 = 1일~8일, 2주차 = 9~15일, 3주차 = 16~23일, 4주차 = 24일~말일.
// 마감 전 = 마감일 당일 저녁 기록(날짜 줄), 마감 후 = 마감일 아래 최종마감 줄. buildGrid 결과(grid)와 그 달 날짜 목록(dates)을 받는다.
export function weekSummaries(grid, dates) {
  const closings = dates.filter((date) => closingRound(date));
  return closings.map((closing, index) => {
    const before = grid.find((row) => row.date === closing && !row.final);
    const after = grid.find((row) => row.date === closing && row.final);
    return {
      round: closingRound(closing),
      from: index === 0 ? dates[0] : nextDate(closings[index - 1]),
      to: closing,
      before: before ? before.cells : [null, null],
      after: after ? after.cells : [null, null],
      afterStrict: Boolean(after && after.strict),
    };
  });
}

// 오늘(YYYY-MM-DD)이 속한 주차에서 offset만큼(음수 = 이전 주차) 이동한 주차. 한 달은 항상 4주차이다.
// 결과: { month: "YYYY-MM", round: 1~4, from, to(마감일) }
export function weekAt(todayText, offset = 0) {
  const [year, month] = String(todayText).split("-").map(Number);
  const dates = monthDates(`${year}-${String(month).padStart(2, "0")}`);
  const closings = dates.filter((date) => closingRound(date));
  const current = Math.max(0, closings.findIndex((date) => date >= todayText));
  const total = year * 12 + (month - 1) + Math.floor((current + offset) / 4);
  const round = (((current + offset) % 4) + 4) % 4 + 1;
  const targetMonth = `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  const targetDates = monthDates(targetMonth);
  const targetClosings = targetDates.filter((date) => closingRound(date));
  const to = targetClosings[round - 1];
  return { month: targetMonth, round, from: round === 1 ? targetDates[0] : nextDate(targetClosings[round - 2]), to };
}

// 홈 대시보드의 지난 주차 값: 내 본코드(memberNo)·서브1·서브2 기록에서 마감 전(마감일 당일 저녁)과 마감 후(최종마감)를 각각 만든다.
// 대실적·소실적은 서브1·서브2 총실적(본인+대+소)을 비교한 큰 값·작은 값이고(NRC 화면과 같음), 둘 다 없으면 본코드 줄의 값을 쓴다.
// rows = 일반 기록, finalRows = 최종마감 기록(없으면 null). 기록이 없으면 해당 항목은 null.
export function weekDashboard({ rows, finalRows = null, memberNo, month, round }) {
  const dates = monthDates(month);
  const closing = dates.filter((date) => closingRound(date))[round - 1];
  if (!closing) return { closing: "", before: null, after: null, afterStrict: false };
  const strict = Boolean(finalRows) && closing >= FINAL_RULE_START;
  const side = (list, date) => {
    const pick = (code) => list.find((row) => row.metric_date === date && String(row.user_id) === String(code));
    const main = pick(memberNo), s1 = pick(memberNo + 1), s2 = pick(memberNo + 2);
    if (!main && !s1 && !s2) return null;
    const t1 = gridValue(s1, "total"), t2 = gridValue(s2, "total");
    let major = null, minor = null;
    if (t1 != null && t2 != null) [major, minor] = [Math.max(t1, t2), Math.min(t1, t2)];
    else if (main) [major, minor] = [gridValue(main, "max_pv"), gridValue(main, "min_pv")];
    return {
      date,
      own: main ? Number(main.ord_pv || 0) : null,
      major,
      minor,
      rank: (main && main.rank_name) || "",
      totalLines: main && main.consumer_total_lines != null ? Number(main.consumer_total_lines) : null,
      realLines: main && main.real_lines != null ? Number(main.real_lines) : null,
    };
  };
  return {
    closing,
    before: side(rows, closing),
    after: strict ? side(finalRows, closing) : side(rows, nextDate(closing)),
    afterStrict: strict,
  };
}

// 두 값 중 큰 쪽이 대실적, 작은 쪽이 소실적(같으면 앞쪽이 대실적). 하나라도 비어 있으면 알 수 없어 빈 문자열.
export function lineNames(a, b) {
  if (a == null || b == null) return ["", ""];
  return Number(a) >= Number(b) ? ["대실적", "소실적"] : ["소실적", "대실적"];
}

export function toGridCsv(grid, people, metricLabel) {
  const header = ["날짜", "마감", ...people.flatMap((p) => [`${p.name || p.code} 서브1 ${metricLabel}`, `${p.name || p.code} 서브2 ${metricLabel}`])];
  const lines = grid.map((row) => [row.date, row.final ? `최종마감${row.round}차` : row.round ? `${row.round}차 마감` : "", ...row.cells].map(csvCell).join(","));
  return "\uFEFF" + [header.map(csvCell).join(","), ...lines].join("\r\n");
}

// 이름·코드를 입력해 사람을 찾는다. 정확히 같은 이름/코드/"이름 (코드)"가 있으면 그것만, 없으면 일부 일치로 찾는다.
// 하위 계보(10단계 밖 하위 보기와 같은 rstLst)를 사람 단위로 묶는다. 본·서브1·서브2는 기록 탭과 같은 규칙(labelCodes),
// 묶이지 않는 코드는 단독. 위 단계부터, 같은 단계는 계보 순서대로. depth: 기준 회원 0부터.
export function subtreeGroups(rstLst) {
  const list = (rstLst || []).filter((r) => /^\d+$/.test(String(r?.userId ?? "")));
  const byId = new Map(list.map((r) => [String(r.userId), r]));
  const depthOf = new Map();
  const depth = (id, guard = 0) => {
    if (depthOf.has(id)) return depthOf.get(id);
    const parent = String(byId.get(id)?.ppId ?? "");
    const d = parent && byId.has(parent) && guard < 500 ? depth(parent, guard + 1) + 1 : 0;
    depthOf.set(id, d);
    return d;
  };
  const labels = labelCodes(list.map((r) => ({ user_id: String(r.userId), user_name: r.userName })));
  const groups = [];
  list.forEach((r, index) => {
    const id = String(r.userId);
    const label = labels.get(id);
    if (label !== "본" && label !== "단독") return;
    const codes = label === "본" ? [[id, "본"], [String(Number(id) + 1), "서브1"], [String(Number(id) + 2), "서브2"]] : [[id, "단독"]];
    groups.push({
      code: id,
      name: r.userName || "",
      rankCd: r.rankCd || "",
      rankName: r.rankNewName || r.rankName || "",
      depth: depth(id),
      index,
      codes: codes.map(([userId, role]) => ({ userId, role, rankCd: byId.get(userId)?.rankCd || "", rankName: byId.get(userId)?.rankNewName || byId.get(userId)?.rankName || "" })),
    });
  });
  return groups.sort((a, b) => a.depth - b.depth || a.index - b.index);
}

// 서브코드 바로 아래 두 사람(매출 기록실의 "김주하 2" 같은 구역). NRC 계보는 두 갈래라 이 둘의 그룹실적이 그 서브코드의 대실적·소실적 라인이다.
// rstLst: 계보 목록(ppId=후원 위 코드, abPos=왼쪽 1·오른쪽 2). 위치 순서대로 최대 2명.
export function lineChildren(rstLst, subCode) {
  return (rstLst || [])
    .filter((r) => String(r?.ppId ?? "") === String(subCode) && /^\d+$/.test(String(r?.userId ?? "")))
    .sort((a, b) => String(a.abPos || "").localeCompare(String(b.abPos || "")))
    .slice(0, 2)
    .map((r) => ({ id: String(r.userId), name: r.userName || "", rankName: r.rankNewName || r.rankName || "" }));
}

// 여러 이름 입력(쉼표·줄바꿈·세미콜론·탭)을 나눈다. 빈 칸·중복은 빼고 입력 순서를 지킨다. 한 이름은 30자까지(서버 제한).
export function splitNames(text) {
  const seen = new Set();
  return String(text || "")
    .split(/[\n,;\t、，]+/)
    .map((name) => name.trim())
    .filter((name) => name && name.length <= 30 && !seen.has(name) && seen.add(name));
}

// 사람 추가 칸에 넣은 이름들을 어디서 찾을지 나눈다(NRC에 묻기 전에 가진 자료로 최대한 해결).
//  inList: 기록 목록에 이름(또는 번호)이 딱 한 명 → 바로 탭에 추가
//  fromViews: 기록엔 없지만 이미 가져온 하위 계보(views)에 딱 한 명 → NRC 없이 바로 등록
//  ambiguous: 같은 이름이 여러 명 → 사용자가 골라야 함
//  nrc: 어디에도 없음 → NRC에서 찾기
// taken: 이미 기록·등록 중인 코드 집합(하위 계보에서 이 코드들이 든 사람은 뺀다).
export function resolveNames(names, people, views = [], taken = new Set()) {
  const out = { inList: [], fromViews: [], ambiguous: [], nrc: [] };
  const low = (v) => String(v || "").trim().toLowerCase();
  for (const name of names) {
    const q = low(name);
    const hits = people.filter((p) => low(p.name) === q || sameNo(p.code, q));
    if (hits.length === 1) {
      out.inList.push({ name, code: hits[0].code });
      continue;
    }
    if (hits.length > 1) {
      out.ambiguous.push({ name, count: hits.length, kind: "list", choices: hits.map((p) => ({ code: p.code, name: p.name, rankName: p.rank || "" })) });
      continue;
    }
    const found = new Map();
    for (const view of views) {
      for (const g of subtreeGroups(view.rstLst)) {
        if ((low(g.name) === q || sameNo(g.code, q)) && !g.codes.some((c) => taken.has(c.userId)) && !found.has(g.code)) found.set(g.code, { ...g, sourceAccountId: view.sourceAccountId || "" });
      }
    }
    if (found.size === 1) out.fromViews.push({ name, group: [...found.values()][0] });
    else if (found.size > 1) out.ambiguous.push({ name, count: found.size, kind: "view", choices: [...found.values()].map((g) => ({ code: g.code, name: g.name, rankName: g.rankName, depth: g.depth, group: g })) });
    else out.nrc.push(name);
  }
  return out;
}

// 이름·"이름 (*번호)"·회원번호(*893496 / 893496 / 2893496)로 찾는다. 화면의 번호는 앞자리를 *로 가린 모양이다(member-no.js).
export function matchPeople(people, text) {
  const query = String(text || "").trim().toLowerCase();
  if (!query) return [];
  const name = (p) => String(p.name || p.code || "").toLowerCase();
  const labels = (p) => [`${name(p)} (${p.code})`, `${name(p)} (${maskNo(p.code)})`];
  const exact = people.filter((p) => labels(p).includes(query) || name(p) === query || sameNo(p.code, query));
  if (exact.length) return exact;
  return people.filter((p) => labels(p).some((l) => l.includes(query)));
}

// 표에 등록한 사람(nrc_tracked_members)을 기록 목록의 '사람'과 같은 모양으로 만든다.
// 등록한 뒤 기록이 쌓이기 전에도 표에 열이 보이도록 한다. knownCodes: 이미 기록에서 묶인 본코드 번호 집합(중복 방지).
// 서브가 없는 단독 코드는 서브1 열 하나로 보여 준다.
export function trackedPeople(tracked, knownCodes = new Set()) {
  const groups = new Map();
  for (const row of tracked || []) {
    const code = String(row.group_id || row.user_id);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(row);
  }
  const people = [];
  for (const [code, rows] of groups) {
    if (knownCodes.has(code)) continue;
    const byRole = (role) => rows.find((row) => row.role === role);
    const main = byRole("본") || rows.find((row) => String(row.user_id) === code) || rows[0];
    const sub1 = byRole("서브1");
    const sub2 = byRole("서브2");
    const id = (row) => (row ? { user_id: String(row.user_id) } : undefined);
    people.push({
      code,
      name: main.user_name || rows.find((row) => row.user_name)?.user_name || code,
      rank: main.rank_name || "",
      main: id(main),
      s1: id(sub1) || (sub2 ? undefined : id(main)),
      s2: id(sub2),
      tracked: true,
    });
  }
  return people;
}

// ---- 오늘(진행 중) 칸 미리 보기 ----
// 공식 기록은 하루가 끝난 뒤 다음 날 오전 6시 30분 이후에 만들어진다(저녁 18~24시 수집 기준). 그 전에는 오늘 칸이 비므로, 오늘 수집한 최신 결과로
// 미리 채워 보여 준다. 공식 기록이 있는 칸은 절대 덮어쓰지 않고, 공식 기록이 생기면 그 값으로 바뀐다.
export function kstDate(value) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

// snapshot: { collected_at, payload }. 수집 시각이 오늘(한국시간)이 아니면 빈 목록(어제 값을 오늘 값처럼 보이지 않게).
export function snapshotRows(snapshot, codes, today) {
  if (!snapshot || !snapshot.collected_at || kstDate(snapshot.collected_at) !== today) return [];
  let payload = snapshot.payload;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return [];
    }
  }
  if (!payload) return [];
  const byId = new Map();
  for (const member of [...(payload.members || []), ...(payload.trackedMembers || [])]) byId.set(String(member.userId), member);
  const lines = (member, field) =>
    Number(member.lineMetricsVersion || 0) >= 2 && member.lineMetricsAvailable?.[field] === true && member[field] != null ? Number(member[field]) : null;
  const rows = [];
  for (const code of new Set((codes || []).filter(Boolean).map(String))) {
    const member = byId.get(code);
    if (!member) continue;
    rows.push({
      metric_date: today,
      user_id: code,
      ord_pv: Number(member.ordPv || 0),
      max_pv: Number(member.maxPv || 0),
      min_pv: Number(member.minPv || 0),
      real_lines: lines(member, "realLines"),
      consumer_total_lines: lines(member, "consumerTotalLines"),
    });
  }
  return rows;
}

// 공식 기록(rows)에 없는 (날짜|코드)만 미리 보기 값(extra)으로 채운다. provisional: 미리 보기로 채운 칸의 키 집합.
export function withProvisional(rows, extra) {
  const have = new Set(rows.map((row) => `${row.metric_date}|${row.user_id}`));
  const added = (extra || []).filter((row) => !have.has(`${row.metric_date}|${row.user_id}`));
  return { rows: [...rows, ...added], provisional: new Set(added.map((row) => `${row.metric_date}|${row.user_id}`)) };
}

// ---- 최종마감 미리 보기 ----
// 최종마감 값은 마감 다음날 00:00~06:00에 수집한 마지막 결과다. 공식 기록(오전 6시 30분 이후 생성) 전에는 그 시간대에
// 수집한 최신 결과로 미리 보여 준다. 시간대 밖의 수집은 쓰지 않는다.
export function kstHour(value) {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", hour: "2-digit", hourCycle: "h23" }).format(new Date(value)));
}

export function finalPreviewRows(snapshot, codes, closingDate) {
  if (!snapshot || !snapshot.collected_at) return [];
  if (kstDate(snapshot.collected_at) !== nextDate(closingDate) || kstHour(snapshot.collected_at) >= 6) return [];
  // 같은 규칙으로 값을 읽되, 날짜는 마감일로 둔다.
  return snapshotRows(snapshot, codes, nextDate(closingDate)).map((row) => ({ ...row, metric_date: closingDate }));
}

// 본사 전회차를 다시 확인할 수 있는 지난 마감일(8·15·23일·말일, 마감 다음 날 09:00 이후, 최근 limitDays일 안). 최신 순.
export function reviewableClosingDates(now = Date.now(), limitDays = 70) {
  const out = [];
  const today = kstDate(now);
  const [y, m, d] = today.split("-").map(Number);
  for (let back = 1; back <= limitDays; back++) {
    const day = new Date(Date.UTC(y, m - 1, d - back));
    const text = day.toISOString().slice(0, 10);
    const dd = day.getUTCDate();
    const lastDay = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
    if (![8, 15, 23, lastDay].includes(dd)) continue;
    // 마감 다음 날 09:00(한국시간) 전에는 본사 값이 확정되지 않는다.
    if (now < Date.parse(`${nextDate(text)}T09:00:00+09:00`)) continue;
    out.push(text);
  }
  return out;
}
