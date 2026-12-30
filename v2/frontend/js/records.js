import { maskNo } from "./member-no.js?v=20261213-11";
import { supabase } from "./supabase.js?v=20260829-34";
import { lineChildren, subtreeGroups, splitNames, resolveNames, closingRound, withDeltas, toPeopleCsv, labelCodes, groupPeople, personValue, GRID_METRICS, monthDates, nextDate, buildGrid, toGridCsv, matchPeople, trackedPeople, kstDate, snapshotRows, withProvisional, finalPreviewRows, FINAL_RULE_START, closingRound as closingRoundOf, moveCode, dropCode, weekSummaries, lineNames } from "./records-logic.js?v=20261216-1";
import { recordSetupCard } from "./record-setup.js?v=20261229-1";
import { growthPane } from "./growth-view.js?v=20261213-11";
import { savedViewsKey, loadViews, saveViews, upsertView, enqueueSubtrees, syncViewsFromServer } from "./subtree-view.js?v=20261213-21";
import { buildSeries, signalFor, lineAssessment, DAILY_RULE, lastDay as monthLast } from "./growth-logic.js?v=20261213-10";

// 기록 탭: 매일 저장된 코드별 대실적·소실적·실회선을 날짜별로 보고 엑셀(CSV)로 내려받는다.
// 표는 nrc_daily_metrics(RUN_051)에서 읽는다. 내 계정 자료만 보인다(RLS).

const number = (value) => Number(value || 0).toLocaleString("ko-KR");
const safe = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

const PAGE = 1000;
// 기록표 본 칸의 직급 보석: 골드(GD) 루비(RD) 에메랄드(ED) 다이아몬드(DD) 스타다이아몬드(SDD) 크라운다이아몬드(CDD) 프레지던트마스터(PM) 임페리얼마스터(IM). [CSS 클래스, 덧붙이는 기호]
const RANK_GEMS = {
  GD: ["rc-gold", ""],
  RD: ["", ""],
  ED: ["rc-emerald", ""],
  DD: ["rc-diamond", ""],
  SDD: ["rc-diamond", '<b class="rc-sym">★</b>'],
  CDD: ["rc-diamond", '<b class="rc-sym">♛</b>'],
  PM: ["rc-master", ""],
  IM: ["rc-imperial", ""],
};
const COLUMNS = "metric_date,source_account_id,user_id,user_name,rank_name,ord_pv,max_pv,min_pv,real_lines,consumer_total_lines,snapshot_collected_at";

async function fetchAll(build) {
  const all = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export async function recordsPage(root, me, tools = {}) {
  root.innerHTML = `<section class="card" id="rcSetup"></section><section class="card"><div class="section-head"><div><h2>기록</h2><p class="help" id="rcInfo">불러오는 중...</p></div></div><div id="rcError" class="error"></div><div id="rcBody"></div></section>`;
  const setupHost = document.getElementById("rcSetup");
  if (tools.recordTools) {
    recordSetupCard(setupHost, tools.recordTools, {
      openCollection: tools.openCollection,
      onDone: () => (setupHost.isConnected ? recordsPage(root, me, tools) : null),
    });
  } else setupHost.remove();
  // 서버 응답을 기다리는 사이 다른 화면으로 이동하면 칸이 사라진다. 그때는 화면에 없는 임시 칸에 써서 오류 없이 넘어간다.
  const $ = (id) => document.getElementById(id) || document.createElement("input");
  const state = { account: "", date: "", rows: [], sort: { key: "code", dir: 1 }, query: "", showMain: false, tracked: [] };

  // RUN_053의 record_kind 열이 있으면 일반 기록('daily')만 날짜별 기록으로 읽는다. 아직 없으면 필터 없이 이전 방식으로 읽는다.
  const dailyOnly = (query) => (state.noKind ? query : query.eq("record_kind", "daily"));

  const latest = async (account) => {
    let query = dailyOnly(supabase.from("nrc_daily_metrics").select("metric_date,source_account_id").eq("owner_id", me.id));
    if (account) query = query.eq("source_account_id", account);
    const { data, error } = await query.order("metric_date", { ascending: false }).limit(PAGE);
    if (error) throw error;
    return data || [];
  };

  const nearDate = async (account, date, direction) => {
    const query = dailyOnly(supabase.from("nrc_daily_metrics").select("metric_date").eq("owner_id", me.id).eq("source_account_id", account));
    const { data, error } = await (direction < 0 ? query.lt("metric_date", date).order("metric_date", { ascending: false }) : query.gt("metric_date", date).order("metric_date", { ascending: true })).limit(1);
    if (error) throw error;
    return data?.[0]?.metric_date || "";
  };

  const loadDay = async (account, date) =>
    fetchAll(() => dailyOnly(supabase.from("nrc_daily_metrics").select(COLUMNS).eq("owner_id", me.id).eq("source_account_id", account).eq("metric_date", date)).order("user_id"));

  // 표에 등록한 사람(RUN_052의 nrc_tracked_members). 표가 아직 없으면 빈 목록으로 보고 등록 기능만 막는다.
  const loadTracked = async () => {
    state.trackedError = "";
    const { data, error } = await supabase.from("nrc_tracked_members").select("user_id,user_name,rank_cd,rank_name,role,group_id").eq("owner_id", me.id).eq("source_account_id", state.account);
    if (error) {
      state.tracked = [];
      state.trackedError = error.message || String(error);
      return;
    }
    state.tracked = data || [];
  };

  // 최신 스냅샷 ID가 바뀔 때까지 미리 보기 원본과 진행 중인 요청을 재사용한다.
  const latestSnapshot = async () => {
    const account = state.account;
    if (state.snapshot?.account === account) return state.snapshot.result;
    const cached = { account, data: null };
    state.snapshot = cached;
    cached.result = (async () => {
      try {
        const result = await supabase
          .from("nrc_sync_snapshots")
          .select("id,collected_at,payload")
          .eq("owner_id", me.id)
          .eq("source_account_id", account)
          .eq("snapshot_type", "combined")
          .order("collected_at", { ascending: false })
          .limit(1);
        if (result.error) throw result.error;
        cached.data = result.data?.[0] || null;
        return cached.data;
      } catch {
        if (state.snapshot === cached) state.snapshot = null;
        return null;
      }
    })();
    return cached.result;
  };

  const sortValue = (person, key) => {
    if (!key.startsWith("sum.")) return personValue(person, key);
    const field = key.slice(4);
    const parts = [person.s1?.[field], person.s2?.[field]].filter((value) => value != null);
    return parts.length ? parts.reduce((sum, value) => sum + Number(value), 0) : null;
  };

  // 사람 단위로 묶고 검색·정렬을 적용한다. 값이 없는 칸은 정렬 방향과 상관없이 아래로 보낸다.
  const view = () => {
    const { people, singles } = groupPeople(state.rows);
    const text = state.query.trim().toLowerCase();
    const match = (name, ...codes) => !text || `${name || ""} ${codes.filter(Boolean).join(" ")}`.toLowerCase().includes(text);
    const list = people.filter((p) => match(p.name, p.code, p.s1?.user_id, p.s2?.user_id));
    const { key, dir } = state.sort;
    list.sort((a, b) => {
      const x = sortValue(a, key);
      const y = sortValue(b, key);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      if (typeof x === "string") return x.localeCompare(y, "ko", { numeric: true }) * dir;
      return (x - y) * dir;
    });
    return { people: list, singles: singles.filter((row) => match(row.user_name, row.user_id)) };
  };

  const deltaHtml = (value) => {
    if (value == null) return '<small class="rc-d">-</small>';
    if (value === 0) return '<small class="rc-d">0</small>';
    return `<small class="rc-d ${value > 0 ? "up" : "down"}">${value > 0 ? "+" : ""}${number(value)}</small>`;
  };
  const linesHtml = (row) => (row.real_lines == null ? '<span class="rc-na">미수집</span>' : `${number(row.real_lines)}회선`);
  const valueCells = (row) =>
    row
      ? `<td class="num">${number(row.max_pv)}${deltaHtml(row.d_max)}</td><td class="num">${number(row.min_pv)}${deltaHtml(row.d_min)}</td><td class="num">${linesHtml(row)}${deltaHtml(row.d_real)}</td>`
      : '<td class="num">-</td><td class="num">-</td><td class="num">-</td>';

  const renderTable = () => {
    const { people, singles } = view();
    const arrow = (key) => (state.sort.key === key ? (state.sort.dir > 0 ? " ▲" : " ▼") : "");
    const th = (key, label, cls = "", title = "") => `<th data-rc-sort="${key}" class="${cls}"${title ? ` title="${title}"` : ""}>${label}${arrow(key)}</th>`;
    const sumTip = "두 서브 합계 기준으로 정렬";
    const head = `<tr><th>날짜</th>${th("name", "이름")}${th("rank", "직급")}<th>구분</th>${th("sum.max_pv", "대실적", "num", sumTip)}${th("sum.min_pv", "소실적", "num", sumTip)}${th("sum.real_lines", "회선수", "num", sumTip)}</tr>`;
    // 한 사람 = 서브1 줄 + 서브2 줄(세로). 본코드 보기를 켜면 맨 위에 본코드 줄이 하나 더 붙는다.
    const personRows = (p) => {
      const parts = [...(state.showMain ? [["본", p.main]] : []), ["서브1", p.s1], ["서브2", p.s2]];
      return parts
        .map(([label, row], index) => {
          const first = index === 0 ? `<td rowspan="${parts.length}" class="rc-date">${safe(state.date)}</td><td rowspan="${parts.length}" class="rc-person">${safe(p.name || "-")}<small class="rc-d">${safe(maskNo(p.code))}</small></td><td rowspan="${parts.length}">${safe(p.rank || "-")}</td>` : "";
          return `<tr class="${index === 0 ? "rc-first" : ""}">${first}<td class="rc-label">${label}</td>${valueCells(row)}</tr>`;
        })
        .join("");
    };
    const body = people.length ? people.map(personRows).join("") : '<tr><td colspan="7" class="help">표시할 기록이 없습니다.</td></tr>';
    const singlesHtml = singles.length
      ? `<h3 class="rc-sub">서브가 없는 단독 코드 (${number(singles.length)}개)</h3><table class="rc-table"><thead><tr><th>이름</th><th>코드</th><th>직급</th><th class="num">대실적</th><th class="num">소실적</th><th class="num">회선수</th></tr></thead><tbody>${singles.map((row) => `<tr><td>${safe(row.user_name || "-")}</td><td>${safe(maskNo(row.user_id))}</td><td>${safe(row.rank_name || "-")}</td><td class="num">${number(row.max_pv)}${deltaHtml(row.d_max)}</td><td class="num">${number(row.min_pv)}${deltaHtml(row.d_min)}</td><td class="num">${linesHtml(row)}${deltaHtml(row.d_real)}</td></tr>`).join("")}</tbody></table>`
      : "";
    $("rcTable").innerHTML = `<table class="rc-table"><thead>${head}</thead><tbody>${body}</tbody></table>${singlesHtml}`;
    $("rcCount").textContent = `${number(people.length)}명${singles.length ? ` · 단독 ${number(singles.length)}개` : ""}`;
    $("rcTable").querySelectorAll("[data-rc-sort]").forEach((cell) => {
      cell.onclick = () => {
        const key = cell.dataset.rcSort;
        state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : ["code", "name", "rank"].includes(key) ? 1 : -1 };
        renderTable();
      };
    });
  };

  let showDay = async (account, date) => {
    $("rcError").textContent = "";
    $("rcTable").innerHTML = '<p class="help">불러오는 중...</p>';
    try {
      const rows = await loadDay(account, date);
      const previousDate = await nearDate(account, date, -1);
      const previousRows = previousDate ? await loadDay(account, previousDate) : [];
      state.account = account;
      state.date = date;
      const labels = labelCodes(rows);
      state.rows = withDeltas(rows, previousRows).map((row) => ({ ...row, label: labels.get(String(row.user_id)) || "단독" }));
      state.previousDate = previousDate;
      const round = closingRound(date);
      $("rcDate").value = date;
      $("rcRound").innerHTML = round ? `<span class="rc-badge">${round}차 마감일</span>` : "";
      const collected = rows.map((row) => row.snapshot_collected_at).filter(Boolean).sort().pop();
      $("rcMeta").textContent = `${date}${previousDate ? ` · 비교 기준 ${previousDate}` : " · 비교할 이전 기록 없음"}${collected ? ` · 수집 ${new Date(collected).toLocaleString("ko-KR")}` : ""}`;
      renderTable();
    } catch (error) {
      $("rcError").textContent = `기록을 불러오지 못했습니다: ${error.message || error}`;
      $("rcTable").innerHTML = "";
    }
  };

  const go = async (direction) => {
    const target = await nearDate(state.account, state.date, direction);
    if (target) showDay(state.account, target);
    else $("rcError").textContent = direction < 0 ? "더 이전 기록이 없습니다." : "더 최근 기록이 없습니다.";
  };

  try {
    const probe = await supabase.from("nrc_daily_metrics").select("record_kind").limit(1);
    state.noKind = Boolean(probe.error);
    const recent = await latest("");
    if (!recent.length) {
      $("rcInfo").textContent = tools.recordTools
        ? "아직 기록이 없습니다. 위 [기록 받기]를 누르면 지금 수집해서 첫 기록을 바로 만들고, 매일 저녁 자동 기록 예약도 함께 만듭니다."
        : "아직 저장된 기록이 없습니다. 자동수집 예약이 돌고 자정이 지나면 첫 기록이 쌓입니다.";
      return;
    }
    const accounts = [...new Set(recent.map((row) => row.source_account_id))].sort();
    $("rcInfo").textContent = "매일 저장된 사람별 서브1·서브2의 대실적·소실적·회선수입니다. 이전 기록일과 비교한 증감이 함께 나옵니다.";
    $("rcBody").innerHTML = `<div class="rc-controls" id="rcAccountBar"><label>계정<select id="rcAccountMain">${accounts.map((a) => `<option value="${safe(a)}">${safe(a)}</option>`).join("")}</select></label></div><div class="view-tabs"><button class="active" id="rcTabDay" type="button">날짜별 보기</button><button id="rcTabWeek" type="button">주차별 보기</button><button id="rcTabOne" type="button">하루 보기</button><button id="rcTabGrowth" type="button">성장 분석</button></div><div id="rcGridPane"><button type="button" id="rcGridToggle" aria-controls="rcGridFilters" aria-expanded="false"><strong>조회 설정</strong><span id="rcFilterSummary"></span></button><div class="rc-controls" id="rcGridFilters"><label>기간(월)<input id="rcMonth" type="month"></label><label>값<select id="rcMetric">${GRID_METRICS.map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label><label class="check" title="매출 기록실과 같은 규칙: 당일 증가액을 직전 3개월 같은 날짜 평균과 비교"><input id="rcSignal" type="checkbox"> 매출 변화 색상</label><button class="secondary compact" id="rcGridCsv" type="button">엑셀(CSV) 내려받기</button></div><p class="help" id="rcSignalHelp" hidden></p><p class="help rc-done" id="rcDoneCheck" hidden></p><div class="rc-ptabs" id="rcPTabs"></div><div id="rcAddBox" class="rc-addbox" hidden><div class="rc-bulk-head"><input id="rcAddNames" placeholder="이름을 쉼표로 여러 명 입력 (예: 김일일, 주이이, 박사사)" autocomplete="off"><button class="primary compact" id="rcAddRun" type="button">추가</button><button class="secondary compact" id="rcAddStop" type="button" hidden>멈추기</button></div><p class="help" style="margin:4px 0 6px">기록에 있는 사람은 바로 탭에 추가하고, 목록에 없는 사람은 가져온 하위 계보에서 찾거나 NRC에서 차례로 찾아(한 명 30초~1분) 표에 등록합니다.</p><div class="rc-addchips" id="rcAddChips"></div><div id="rcPick"></div><details id="rcSubDetails"><summary>하위 계보에서 골라 등록 (기준 회원 아래 10단계를 한 번에 가져오기)</summary><div class="rc-bulk-head" style="margin-top:8px"><input id="rcSubBase" list="rcSubBaseList" placeholder="기준 회원 이름 또는 번호 (예: 고길형)" autocomplete="off"><datalist id="rcSubBaseList"></datalist><button class="primary compact" id="rcSubFetch" type="button">하위 가져오기</button></div><p class="help" style="margin:4px 0 6px">로그인 한 번으로 아래 10단계를 가져옵니다(1~5분). 가져온 하위의 이름은 위 칸에 넣어도 NRC 검색 없이 바로 등록됩니다.</p><div class="rc-bulk-head" id="rcSubSaved"></div><div id="rcSubPick" hidden><div class="rc-bulk-head"><span class="help" id="rcSubInfo"></span><input id="rcSubFilter" placeholder="이름·번호로 좁히기" autocomplete="off"><label class="check"><input id="rcSubAll" type="checkbox"> 모두 선택</label><button class="primary compact" id="rcSubAdd" type="button" disabled>선택한 사람 표에 등록</button></div><div class="rc-bulk-list" id="rcSubList"></div></div></details></div><p class="help" id="rcLookupStatus"></p><div id="rcLookup"></div><div class="rc-wrap" id="rcGridTable"></div><p class="help">"전체" 탭은 탭으로 열어 둔 사람들의 서브1·서브2를 한 표로 보여 주고, 이름 탭은 그 사람만 보여 줍니다. 이름 탭 끝의 ×는 탭 닫기, +는 사람 추가입니다. 10단계 밖의 하위는 "NRC에서 찾기"로 찾은 뒤 "표에 등록"하면 다음 수집부터 매일 기록됩니다. 노란 줄은 마감일(8일·15일·23일·말일)입니다. 기록이 없는 날은 "-"입니다. 오늘 칸은 오늘 수집한 최신 값을 회색 기울임으로 미리 보여 주고, 공식 기록이 만들어지면 그 값으로 바뀝니다. 날짜 칸은 그날 저녁 6시~자정에 마지막으로 수집한 값이고, 마감일 아래의 "최종마감" 줄은 마감 다음날 0~6시에 마지막으로 수집한 값입니다. 공식 기록은 다음 날 오전 6시 30분 이후에 만들어지며, 그 시간대에 수집이 없으면 "-"로 둡니다. 기록은 매일 한 번 쌓이므로 처음에는 비어 있고 날이 지날수록 채워집니다.</p></div><div id="rcWeekPane" hidden><div class="rc-controls"><label>기간(월)<input id="rcWeekMonth" type="month"></label><button class="secondary compact" id="rcWeekPrev" type="button">◀ 이전 달</button><button class="secondary compact" id="rcWeekNext" type="button">다음 달 ▶</button></div><div class="rc-weeks" id="rcWeeks"></div><p class="help">내 서브1·서브2의 주차별 값입니다. 1주차는 1~8일, 2주차는 9~15일, 3주차는 16~23일, 4주차는 24일~말일이며, 마감일이 지나면 완료로 표시됩니다. <b>마감 전</b>은 마감일 당일 저녁(18~24시)에 마지막으로 수집한 총실적(본인+대+소)이고, <b>마감 후</b>는 마감 다음 날 0~6시에 수집한 최종마감 기록입니다. 값 옆의 대실적·소실적은 두 값을 비교해 큰 쪽·작은 쪽에 붙입니다. 기록은 지우지 않고 계속 보관되어 이전 달로 돌아가 볼 수 있습니다. 기록이 없는 곳은 "-"입니다.</p></div><div id="rcGrowthPane" hidden></div><div id="rcDayPane" hidden><div class="rc-controls"><label>계정<select id="rcAccount">${accounts.map((a) => `<option value="${safe(a)}">${safe(a)}</option>`).join("")}</select></label><div class="rc-datebox"><button class="secondary compact" id="rcPrev" type="button">◀ 이전</button><input id="rcDate" type="date"><button class="secondary compact" id="rcNext" type="button">다음 ▶</button></div><label>검색<input id="rcSearch" placeholder="이름 또는 코드"></label><label class="check"><input id="rcMain" type="checkbox"> 본코드도 보기</label><button class="secondary compact" id="rcCsv" type="button">엑셀(CSV) 내려받기</button></div><p class="help"><span id="rcRound"></span> <span id="rcMeta"></span> · <span id="rcCount"></span></p><div class="rc-wrap" id="rcTable"></div><p class="help">증감은 바로 이전에 기록된 날짜와 비교한 값입니다. 실회선이 "미수집"이면 그날 읽지 못한 값이며 0과 다릅니다. 마감일은 8일·15일·23일·말일입니다. 본코드는 마감 계산에만 쓰여서 기본으로 숨겼습니다(“본코드도 보기”로 표시). 이름 아래 작은 숫자는 본코드 번호입니다.</p></div>`;

    const first = async (account) => {
      const rows = await latest(account);
      if (rows.length) await showDay(account, rows[0].metric_date);
    };
    // 계정 선택은 위쪽(모든 보기 공통)과 하루 보기 안쪽 둘 다에서 할 수 있고, 서로 같은 값으로 맞춘다.
    const syncAccount = (account) => {
      $("rcAccount").value = account;
      $("rcAccountMain").value = account;
    };
    const pickAccount = (account) => {
      syncAccount(account);
      return first(account);
    };
    $("rcAccount").onchange = () => pickAccount($("rcAccount").value);
    $("rcAccountMain").onchange = () => pickAccount($("rcAccountMain").value);
    $("rcPrev").onclick = () => go(-1);
    $("rcNext").onclick = () => go(1);
    $("rcDate").onchange = () => {
      if ($("rcDate").value) showDay(state.account, $("rcDate").value);
    };
    $("rcMain").onchange = () => {
      state.showMain = $("rcMain").checked;
      renderTable();
    };
    $("rcSearch").oninput = () => {
      state.query = $("rcSearch").value;
      renderTable();
    };
    $("rcCsv").onclick = () => {
      const { people, singles } = view();
      const blob = new Blob([toPeopleCsv(people, singles, state.date, state.account)], { type: "text/csv;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `기록_${state.account}_${state.date}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    // ---- 날짜별 보기 ----
    const ALL = "*all";
    const grid = { codes: [], active: ALL, month: "", metric: "total", signal: true };
    try { grid.signal = localStorage.getItem("nrc.records.signal") !== "0"; } catch {}
    let signalCache = null; // 매출 변화 색상용 직전 3개월 기록 { key, result }
    const filterToggle = $("rcGridToggle");
    filterToggle.onclick = () => {
      filterToggle.setAttribute("aria-expanded", String(filterToggle.getAttribute("aria-expanded") !== "true"));
    };
    const tabsKey = () => `nrc.records.tabs.${state.account}`;
    const saveTabs = () => {
      try {
        localStorage.setItem(tabsKey(), JSON.stringify({ codes: grid.codes, active: grid.active }));
      } catch {
        // 저장 공간을 못 써도 화면은 정상 동작한다.
      }
    };
    const loadTabs = () => {
      try {
        const saved = JSON.parse(localStorage.getItem(tabsKey()) || "null");
        return saved && Array.isArray(saved.codes) ? saved : null;
      } catch {
        return null;
      }
    };
    const peopleOf = () => {
      const recorded = groupPeople(state.rows).people.filter((p) => p.s1 || p.s2);
      return [...recorded, ...trackedPeople(state.tracked, new Set(recorded.map((p) => p.code)))];
    };
    const isTracked = (code) => state.tracked.some((row) => String(row.group_id || row.user_id) === String(code));
    // 라인 탭(매출 기록실의 "김주하 2"): 코드 "L:<서브코드>", 두 칸 = 그 서브코드 바로 아래 두 사람의 값. 정의는 계정별로 이 브라우저에 저장.
    const linesKey = () => `nrc.records.lines.${state.account}`;
    const loadLines = () => {
      try {
        return JSON.parse(localStorage.getItem(linesKey()) || "{}") || {};
      } catch {
        return {};
      }
    };
    const saveLine = (code, def) => {
      try {
        localStorage.setItem(linesKey(), JSON.stringify({ ...loadLines(), [code]: def }));
      } catch {}
    };
    const chosenPeople = () => {
      const all = peopleOf();
      const lines = loadLines();
      return grid.codes
        .map((code) => {
          if (code.startsWith("L:")) {
            const def = lines[code];
            return def ? { code, name: def.name, s1: def.children[0]?.id || "", s2: def.children[1]?.id || "", heads: def.children.map((c) => c.name), sub: def.sub, line: true } : null;
          }
          const p = all.find((person) => person.code === code);
          return p ? { code: p.code, name: p.name, s1: p.s1?.user_id || "", s2: p.s2?.user_id || "" } : null;
        })
        .filter(Boolean);
    };
    const activePerson = () => chosenPeople().find((p) => p.code === grid.active) || null;
    const renderGridPickers = () => {
      const all = peopleOf();
      // 기록 완료 확인: 등록한 사람 중 기준 날짜(state.date)에 값이 읽힌 사람과 아직 비어 있는 사람을 센다.
      {
        const box = $("rcDoneCheck");
        const trackedCodes = new Set(state.tracked.map((row) => String(row.group_id || row.user_id)));
        if (box) {
          const missing = all.filter((p) => p.tracked && trackedCodes.has(String(p.code)));
          const done = trackedCodes.size - missing.length;
          box.hidden = !trackedCodes.size;
          box.classList.toggle("rc-done-warn", missing.length > 0);
          box.textContent = missing.length
            ? `등록 ${trackedCodes.size}명 중 ${state.date} 기록 ${done}명 · 아직 기록 없음 ${missing.length}명: ${missing.map((p) => maskNo(p.name || p.code)).join(", ")}`
            : `등록 ${trackedCodes.size}명 모두 ${state.date} 기록이 들어왔습니다.`;
        }
      }
      const people = chosenPeople();
      grid.codes = people.map((p) => p.code);
      if (grid.active !== ALL && !activePerson()) grid.active = ALL;
      $("rcPTabs").innerHTML = `<div class="rc-ptab${grid.active === ALL ? " active" : ""}"><button type="button" data-rc-tab="${ALL}" title="모든 사람을 한 번에 보기">전체</button></div>${people
        .map((p) => `<div class="rc-ptab${p.code === grid.active ? " active" : ""}" draggable="true" data-rc-drag="${safe(p.code)}" title="끌어서 순서를 바꿀 수 있습니다"><button type="button" data-rc-tab="${safe(p.code)}">${safe(maskNo(p.name || p.code))}</button>${p.code === grid.active ? `<a href="#" data-rc-move="-1" data-rc-code="${safe(p.code)}" title="앞으로">◀</a><a href="#" data-rc-move="1" data-rc-code="${safe(p.code)}" title="뒤로">▶</a>` : ""}<a href="#" data-rc-del="${safe(p.code)}" title="탭 닫기">×</a></div>`)
        .join("")}<button type="button" class="rc-ptab-add" id="rcAddTab" title="사람 추가·NRC에서 찾기">+</button>${(() => {
          const ap = activePerson();
          if (!ap || ap.line) return "";
          return [["s1", "1"], ["s2", "2"]].filter(([k]) => ap[k]).map(([k, n]) => `<button type="button" class="secondary compact" data-rc-line="${k}" title="서브${n}(${safe(maskNo(ap[k]))}) 바로 아래 두 사람(대실적·소실적 라인)을 따로 봅니다">서브${n} 라인</button>`).join("");
        })()}${grid.active !== ALL && isTracked(grid.active) ? '<button type="button" class="secondary compact" id="rcUntrack" title="이 사람을 매일 기록에서 뺍니다">등록 해제</button>' : ""}`;
      $("rcPTabs").querySelectorAll("[data-rc-tab]").forEach((button) => {
        button.onclick = () => {
          grid.active = button.dataset.rcTab;
          saveTabs();
          renderGridPickers();
          drawGrid();
        };
      });
      const reorder = (next) => {
        grid.codes = next;
        saveTabs();
        renderGridPickers();
        drawGrid();
      };
      $("rcPTabs").querySelectorAll("[data-rc-move]").forEach((link) => {
        link.onclick = (event) => {
          event.preventDefault();
          reorder(moveCode(grid.codes, link.dataset.rcCode, Number(link.dataset.rcMove)));
        };
      });
      let dragging = "";
      $("rcPTabs").querySelectorAll("[data-rc-drag]").forEach((tab) => {
        tab.ondragstart = (event) => {
          dragging = tab.dataset.rcDrag;
          tab.classList.add("dragging");
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", dragging);
          }
        };
        tab.ondragend = () => {
          dragging = "";
          $("rcPTabs").querySelectorAll(".dragging,.dragover").forEach((el) => el.classList.remove("dragging", "dragover"));
        };
        tab.ondragover = (event) => {
          if (!dragging || dragging === tab.dataset.rcDrag) return;
          event.preventDefault();
          tab.classList.add("dragover");
        };
        tab.ondragleave = () => tab.classList.remove("dragover");
        tab.ondrop = (event) => {
          event.preventDefault();
          const from = dragging;
          dragging = "";
          if (from) reorder(dropCode(grid.codes, from, tab.dataset.rcDrag));
        };
      });
      $("rcPTabs").querySelectorAll("[data-rc-del]").forEach((link) => {
        link.onclick = (event) => {
          event.preventDefault();
          grid.codes = grid.codes.filter((code) => code !== link.dataset.rcDel);
          if (grid.active === link.dataset.rcDel) grid.active = ALL;
          saveTabs();
          renderGridPickers();
          drawGrid();
        };
      });
      $("rcAddTab").onclick = () => {
        $("rcAddBox").hidden = !$("rcAddBox").hidden;
        if (!$("rcAddBox").hidden) {
          renderBulk();
          renderSub();
          $("rcAddNames").focus();
        }
      };
      if (!$("rcAddBox").hidden) {
        renderBulk();
        renderSub();
      }
      if ($("rcUntrack")) $("rcUntrack").onclick = untrack;
      $("rcPTabs").querySelectorAll("[data-rc-line]").forEach((button) => {
        button.onclick = () => openLine(activePerson(), button.dataset.rcLine, button);
      });
    };
    // 서브코드 아래 두 사람을 최신 계보(내 수집 스냅샷, 없으면 가져온 하위 계보)에서 찾아 라인 탭을 연다.
    // 두 사람이 매일 기록에 없으면(10단계 밖) 표에 등록해 다음 수집부터 기록되게 한다.
    const openLine = async (person, key, button) => {
      if (!person || !person[key]) return;
      const subCode = String(person[key]);
      const code = `L:${subCode}`;
      const label = `${person.name || maskNo(person.code)} ${key === "s1" ? "1" : "2"}`;
      if (button) button.disabled = true;
      $("rcError").textContent = "";
      try {
        const snapshot = await latestSnapshot();
        let payload = snapshot?.payload;
        if (typeof payload === "string") payload = JSON.parse(payload);
        let children = lineChildren(payload?.rstLst, subCode);
        if (!children.length) for (const view of loadViews(subKey)) if (!children.length) children = lineChildren(view.rstLst, subCode);
        if (!children.length) throw Error(`${label}(${maskNo(subCode)}) 바로 아래 사람을 계보에서 찾지 못했습니다. 아래에 아무도 없거나 내 계보 10단계 밖이면, + > "하위 계보에서 골라 등록"에서 ${person.name || "이 사람"} 기준으로 하위를 먼저 가져와 주세요.`);
        const recorded = new Set(state.rows.map((r) => String(r.user_id)));
        const missing = children.filter((c) => !recorded.has(c.id) && !state.tracked.some((r) => String(r.user_id) === c.id));
        if (missing.length) {
          if (trackedCount() + missing.length > TRACK_LIMIT) throw Error(`등록 한도(코드 ${TRACK_LIMIT}개)를 넘어 ${missing.map((c) => c.name).join(", ")}을(를) 등록할 수 없습니다.`);
          await registerGroups(missing.map((c) => ({ code: c.id, name: c.name, codes: [{ userId: c.id, role: "단독", rankName: c.rankName }] })));
        }
        saveLine(code, { name: label, sub: subCode, children });
        grid.codes = grid.codes.filter((c) => c !== code && !missing.some((m) => m.id === c));
        grid.codes.splice(Math.max(0, grid.codes.indexOf(person.code) + 1), 0, code);
        grid.active = code;
        saveTabs();
        renderGridPickers();
        drawGrid();
        $("rcLookupStatus").textContent = `${label} 라인: ${children.map((c) => `${c.name} ${maskNo(c.id)}`).join(" · ")}${missing.length ? ` — ${missing.map((c) => c.name).join(", ")}은(는) 매일 기록에 없어 표에 등록했습니다(다음 수집부터 기록).` : ""}`;
      } catch (error) {
        $("rcError").textContent = error.message || String(error);
      } finally {
        if (button && button.isConnected) button.disabled = false;
      }
    };
    const untrack = async () => {
      const person = activePerson();
      if (!person) return;
      if (!confirm(`${person.name || person.code}의 등록을 해제할까요? 앞으로 이 사람은 매일 기록에 추가되지 않습니다. 이미 쌓인 기록은 남습니다.`)) return;
      try {
        const { error } = await supabase.from("nrc_tracked_members").delete().eq("owner_id", me.id).eq("source_account_id", state.account).eq("group_id", String(person.code));
        if (error) throw error;
        state.tracked = state.tracked.filter((row) => String(row.group_id || row.user_id) !== String(person.code));
        grid.codes = grid.codes.filter((code) => code !== person.code);
        grid.active = ALL;
        saveTabs();
        renderGridPickers();
        drawGrid();
        renderLookups();
      } catch (error) {
        $("rcError").textContent = `등록 해제에 실패했습니다: ${error.message || error}`;
      }
    };
    const gridPane = $("rcGridPane");
    let monthCache = null;
    let drawNumber = 0;
    function metricQuery(account, codes, dates, columns) {
      return supabase.from("nrc_daily_metrics").select(columns).eq("owner_id", me.id)
        .eq("source_account_id", account).in("user_id", codes)
        .gte("metric_date", dates[0]).lte("metric_date", nextDate(dates[dates.length - 1]));
    }
    // 마감차수별 본코드 직급(수집기 20261217 이상이 전회차 확인 때 저장). 표가 없거나 읽지 못하면 빈 값 = 본 칸 비움.
    async function loadClosingRanks(account, mains, dates) {
      const closings = dates.filter((date) => closingRoundOf(date));
      if (!closings.length || !mains.length) return new Map();
      const { data, error } = await supabase.from("nrc_closing_ranks").select("closing_date,member_no,rank_name")
        .eq("owner_id", me.id).eq("source_account_id", account).in("member_no", mains).in("closing_date", closings);
      if (error) return new Map();
      return new Map((data || []).map((r) => [`${r.closing_date}|${r.member_no}`, r.rank_name]));
    }
    async function loadMonth(account, codes, dates) {
      const query = () => metricQuery(account, codes, dates, COLUMNS + ",created_at");
      const ordered = (q) => q.order("metric_date").order("user_id");
      const [daily, final] = await Promise.all([
        fetchAll(() => ordered(dailyOnly(query()))),
        state.noKind ? null : fetchAll(() => ordered(query().eq("record_kind", "final"))),
      ]);
      const revision = [...daily, ...(final || [])].reduce((max, row) => row.created_at > max ? row.created_at : max, "");
      return { daily, final, revision };
    }
    const drawGrid = async () => {
      const draw = ++drawNumber;
      grid.last = null;
      const [year, month] = grid.month.split("-");
      const monthLabel = month ? `${year}년 ${Number(month)}월` : "기간 선택";
      const metricLabel = GRID_METRICS.find(([key]) => key === grid.metric)?.[1].split(" ")[0] || "";
      $("rcFilterSummary").textContent = `${monthLabel} · ${metricLabel}`;
      const everyone = grid.active === ALL;
      const person = activePerson();
      const people = everyone ? chosenPeople() : person ? [person] : [];
      const target = $("rcGridTable");
      if (!people.length) {
        target.innerHTML = '<p class="help" style="padding:12px">표에 올려 둔 사람이 없습니다. 위의 + 로 사람을 추가하거나, 목록에 없으면 "NRC에서 찾기"로 찾아 "표에 등록"하세요.</p>';
        return;
      }
      if (!grid.month) return;
      try {
        const dates = monthDates(grid.month);
        const codes = [...new Set(people.flatMap((p) => [p.s1, p.s2]).filter(Boolean))].sort();
        const account = state.account;
        const key = JSON.stringify([account, grid.month, codes]);
        if (monthCache?.key !== key) {
          target.innerHTML = '<p class="help" style="padding:12px">불러오는 중...</p>';
          monthCache = { key, account, codes, dates, result: loadMonth(account, codes, dates) };
        }
        const { daily: officialRows, final: officialFinal } = await monthCache.result;
        if (draw !== drawNumber || !target.isConnected || account !== state.account) return;
        // 오늘이 표 범위(최종마감 줄이 쓰는 다음 날 포함)에 들면, 오늘 수집한 최신 값을 공식 기록이 없는 칸에만 미리 채운다.
        const today = kstDate(new Date());
        monthCache.displayDate = today;
        let rows = officialRows;
        let provisional = new Set();
        let finalRows = officialFinal;
        let finalProvisional = new Set();
        const snapshotNeeded = (today >= dates[0] && today <= nextDate(dates[dates.length - 1])) || (finalRows && dates.some((date) => closingRoundOf(date) && date >= FINAL_RULE_START && nextDate(date) === today));
        if (snapshotNeeded) {
          const snapshot = await latestSnapshot();
          if (draw !== drawNumber || !target.isConnected || account !== state.account) return;
          if (today >= dates[0] && today <= nextDate(dates[dates.length - 1])) ({ rows, provisional } = withProvisional(officialRows, snapshotRows(snapshot, codes, today)));
          if (finalRows) {
            const preview = dates.filter((date) => closingRoundOf(date) && date >= FINAL_RULE_START).flatMap((date) => finalPreviewRows(snapshot, codes, date));
            ({ rows: finalRows, provisional: finalProvisional } = withProvisional(officialFinal, preview));
          }
        }
        const cellCodes = people.flatMap((p) => [p.s1, p.s2]);
        const unit = grid.metric === "real_lines" ? "회선" : "";
        // 매출 변화 색상(매출 기록실 규칙): 총실적 값일 때만. 당일 증가액을 직전 3개월 같은 날짜 평균과 비교한다.
        $("rcSignal").checked = grid.signal;
        $("rcSignal").disabled = grid.metric !== "total";
        $("rcSignalHelp").hidden = !(grid.signal && grid.metric === "total") && grid.metric !== "real_lines";
        $("rcSignalHelp").innerHTML = grid.metric === "real_lines"
          ? "회선수가 그날 직급의 유지 기준보다 적으면 <span class=\"rc-short\" style=\"padding:0 4px\">연한 빨간색</span>입니다(DT 1 · GD 2 · RD 4 · ED 5 · DD 7 · SDD 8 · CDD 9회선, 미수집은 판단하지 않음)."
          : `매출 변화: 당일 증가액(1·9·16·24일은 누적값)을 직전 3개월 같은 날짜 평균과 비교해 ${DAILY_RULE}이면 <span class="rc-sig-up" style="padding:0 4px">증가 핑크</span> / <span class="rc-sig-down" style="padding:0 4px">감소 파랑</span>. 최소 2개월 자료가 있어야 하고, 칸에 마우스를 올리면 근거가 보입니다. 오늘 미리보기 값은 비교하지 않습니다.`;
        let signalAt = () => null;
        if (grid.signal && grid.metric === "total") {
          const first = dates[0].slice(0, 7);
          const [y, m] = first.split("-").map(Number);
          const prevMonths = [3, 2, 1].map((k) => { const d = new Date(y, m - 1 - k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; });
          const histDates = prevMonths.flatMap((pm) => Array.from({ length: monthLast(pm) }, (_, i) => `${pm}-${String(i + 1).padStart(2, "0")}`));
          const histKey = JSON.stringify([account, first, codes]);
          if (signalCache?.key !== histKey) signalCache = { key: histKey, result: loadMonth(account, codes, histDates) };
          const history = await signalCache.result.catch(() => null);
          if (draw !== drawNumber || !target.isConnected || account !== state.account) return;
          if (history) {
            const series = buildSeries([...history.daily, ...rows], null, { provisional });
            signalAt = (date, code) => (code ? signalFor(series, date, code) : null);
          }
        }
        // 회선 유지 판정: 회선수 값일 때 그 칸 기록의 직급 기준과 비교한다.
        const rankAt = new Map();
        {
          for (const r of rows) rankAt.set(`d|${r.metric_date}|${r.user_id}`, r.rank_name);
          for (const r of finalRows || []) rankAt.set(`f|${r.metric_date}|${r.user_id}`, r.rank_name);
        }
        const closingRanks = await loadClosingRanks(account, people.filter((p) => !p.line).map((p) => p.code), dates);
        if (draw !== drawNumber || !target.isConnected || account !== state.account) return;
        const data = buildGrid(rows, people, dates, grid.metric, finalRows);
        if (provisional.size) {
          // 이전 방식의 최종마감 줄(다음 날 기록)에는 오늘 미리 보기 값을 섞지 않고 공식 기록만 쓴다.
          const official = buildGrid(officialRows, people, dates, grid.metric, finalRows);
          data.forEach((row, index) => {
            if (row.final && !row.strict) row.cells = official[index].cells;
          });
        }
        grid.last = { data, people, metricLabel, everyone };
        // 마감일은 두 줄: 그날 줄 + 바로 아래 "최종마감N차"(마감일 다음날 0시 기록).
        const previewTip = "수집한 최신 값(진행 중)입니다. 공식 기록(다음 날 오전 6시 30분 이후)이 만들어지면 그 값으로 바뀝니다.";
        const won = (v) => Math.round(v).toLocaleString("ko-KR");
        const signalTip = (sig) => sig.average == null ? sig.reason
          : `당일 증가 ${won(sig.current)} · 과거 평균 ${won(sig.average)} · 차액 ${sig.difference >= 0 ? "+" : ""}${won(sig.difference)}${sig.percent != null ? ` · ${sig.percent >= 0 ? "+" : ""}${sig.percent.toFixed(1)}%` : ""} · 비교 ${sig.count}개월(${sig.history.map((h) => `${h.month} ${won(h.value)}`).join(", ")}) · ${sig.reason}`;
        const cell = (value, preview, extra = "", title = "") =>
          value == null ? '<td class="num rc-na">-</td>' : preview ? `<td class="num rc-prov" title="${previewTip}">${number(value)}${unit}</td>` : `<td class="num${extra}"${title ? ` title="${safe(title)}"` : ""}>${number(value)}${unit}</td>`;
        const mainCell = (row, p) => {
          if (p.line) return "";
          const rank = row.final ? closingRanks.get(`${row.date}|${p.code}`) : null;
          const gem = RANK_GEMS[rank] ? `<i class="rc-ruby ${RANK_GEMS[rank][0]}" aria-hidden="true"></i>${RANK_GEMS[rank][1]}` : "";
          return `<td class="rc-main"${rank ? ` title="${safe(row.round)}차 마감 직급 ${safe(rank)}"` : ""}>${rank ? `${gem}${safe(rank)}` : ""}</td>`;
        };
        const cells = (row) => {
          // 새 규칙의 최종마감 줄은 마감일 기준 최종마감 기록을, 이전 규칙의 줄은 다음 날 일반 기록을 쓴다.
          const set = row.final && row.strict ? finalProvisional : provisional;
          const cellDate = row.final && !row.strict ? nextDate(row.date) : row.date;
          const parts = row.cells.map((value, index) => {
            const code = cellCodes[index];
            let extra = "";
            let title = "";
            if (!row.final && value != null) {
              const sig = signalAt(row.date, code);
              if (sig?.direction) extra = sig.direction === "up" ? " rc-sig-up" : " rc-sig-down";
              if (sig) title = signalTip(sig);
            }
            if (grid.metric === "real_lines" && value != null) {
              const rank = rankAt.get(`${row.final && row.strict ? "f" : "d"}|${cellDate}|${code}`);
              const judged = lineAssessment(value, rank);
              if (judged.required != null) title = `${judged.rank} 기준 ${judged.required}회선${judged.short ? " · 부족" : " · 충족"}`;
              if (judged.short) extra += " rc-short";
            }
            return cell(value, set.has(`${cellDate}|${code}`), extra, title);
          });
          // 사람마다 [본(직급만) · 서브1 · 서브2]. 본 칸은 최종마감 줄에만 그 마감차수의 직급(하위마감매출 확정값)을 보여 준다.
          return people.map((p, k) => `${mainCell(row, p)}${parts[2 * k]}${parts[2 * k + 1]}`).join("");
        };
        const dayRows = (row) =>
          row.final
            ? `<tr class="rc-final"><td class="rc-dayno">최종마감${row.round}차<small>${row.strict ? `${row.round}차(마감)` : `${safe(nextDate(row.date))} 기록`}</small></td>${cells(row)}</tr>`
            : `<tr class="${row.round ? "rc-closing" : ""}"><td class="rc-dayno">${safe(row.date)}${row.date === today ? "<small>오늘 · 진행 중</small>" : ""}${row.round ? `<small>${row.round}차 마감일</small>` : ""}</td>${cells(row)}</tr>`;
        const mainHead = (p) => (p.line ? "" : `<th class="rc-main-h">본<small class="rc-d">${safe(maskNo(p.code))}</small></th>`);
        const head = everyone
          ? `<tr><th rowspan="2" class="rc-stick">날짜</th>${people.map((p) => `<th colspan="${p.line ? 2 : 3}" class="rc-group">${safe(p.line ? p.name : maskNo(p.name || p.code))}${p.line ? `<small class="rc-d">${safe(maskNo(p.sub))} 아래</small>` : ""}</th>`).join("")}</tr><tr>${people.map((p) => `${mainHead(p)}<th class="num">${safe(p.heads ? p.heads[0] || "-" : "서브1")}<small class="rc-d">${safe(maskNo(p.s1 || "-"))}</small></th><th class="num">${safe(p.heads ? p.heads[1] || "-" : "서브2")}<small class="rc-d">${safe(maskNo(p.s2 || "-"))}</small></th>`).join("")}</tr>`
          : `<tr><th class="rc-stick">날짜</th>${people.map((p) => `${mainHead(p)}<th class="num">${safe(p.heads ? p.heads[0] || "-" : "서브1")} ${safe(metricLabel)}<small class="rc-d">${safe(maskNo(p.s1 || "-"))}</small></th><th class="num">${safe(p.heads ? p.heads[1] || "-" : "서브2")} ${safe(metricLabel)}<small class="rc-d">${safe(maskNo(p.s2 || "-"))}</small></th>`).join("")}</tr>`;
        target.innerHTML = `<table class="rc-table rc-grid"><thead>${head}</thead><tbody>${data
          .map(dayRows)
          .join("")}</tbody></table>`;
        // 머리글이 두 줄(이름 줄 + 서브 줄)일 때, 아래 줄이 위 줄(이름) 바로 밑에 붙도록 첫 줄 높이를 CSS에 알려 준다.
        const firstHeadRow = target.querySelector("thead tr");
        if (firstHeadRow) target.style.setProperty("--rc-head1", `${firstHeadRow.offsetHeight}px`);
      } catch (error) {
        if (draw !== drawNumber || !target.isConnected) return;
        monthCache = null;
        target.innerHTML = "";
        $("rcError").textContent = `기록을 불러오지 못했습니다: ${error.message || error}`;
      }
    };
    async function checkVisibleMonth() {
      const cached = monthCache;
      try {
        if (!gridPane.isConnected || gridPane.hidden || document.hidden || !cached || !grid.last) return;
        const { account, codes, dates } = cached;
        const today = kstDate(new Date());
        const recent = today >= dates[0] && today <= nextDate(dates[dates.length - 1]);
        const [metrics, snapshot] = await Promise.all([
          metricQuery(account, codes, dates, "created_at").order("created_at", { ascending: false }).limit(1),
          recent ? supabase.from("nrc_sync_snapshots").select("id").eq("owner_id", me.id)
            .eq("source_account_id", account).eq("snapshot_type", "combined").order("collected_at", { ascending: false }).limit(1) : null,
        ]);
        const { revision } = await cached.result;
        if (monthCache !== cached || !gridPane.isConnected || gridPane.hidden) return;
        const changed = !metrics.error && (metrics.data?.[0]?.created_at || "") !== revision;
        const newSnapshot = snapshot && !snapshot.error && snapshot.data?.[0]?.id !== state.snapshot?.data?.id;
        if (changed) monthCache = null;
        if (newSnapshot) state.snapshot = null;
        if (changed || newSnapshot || today !== cached.displayDate) await drawGrid();
      } catch {
        // A transient refresh failure leaves the displayed records available.
      } finally {
        if (gridPane.isConnected) setTimeout(checkVisibleMonth, 60000);
      }
    }
    setTimeout(checkVisibleMonth, 60000);
    const resetGrid = () => {
      const saved = loadTabs();
      const exists = new Set(peopleOf().map((p) => p.code));
      const codes = (saved?.codes || []).filter((code) => exists.has(code));
      grid.codes = codes.length ? codes : peopleOf().slice(0, 3).map((p) => p.code);
      grid.active = codes.includes(saved?.active) ? saved.active : ALL;
      renderGridPickers();
      drawGrid();
    };
    // ---- 주차별 보기: 내 서브1·서브2의 마감 전·후 값 ----
    const week = { month: "" };
    const mdText = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
    const shiftMonth = (monthText, delta) => {
      const [year, month] = monthText.split("-").map(Number);
      const moved = new Date(year, month - 1 + delta, 1);
      return `${moved.getFullYear()}-${String(moved.getMonth() + 1).padStart(2, "0")}`;
    };
    const drawWeeks = async () => {
      const box = $("rcWeeks");
      const memberNo = Number(String(me.member_no || "").replace(/[^0-9]/g, ""));
      if (!memberNo) {
        box.innerHTML = '<p class="help">프로필에 회원번호가 없어 내 서브코드를 알 수 없습니다. 설정 > 내 정보에서 회원번호를 입력해 주세요.</p>';
        return;
      }
      if (!week.month) week.month = kstDate(new Date()).slice(0, 7);
      $("rcWeekMonth").value = week.month;
      box.innerHTML = '<p class="help" style="padding:12px">불러오는 중...</p>';
      try {
        const dates = monthDates(week.month);
        const last = dates[dates.length - 1];
        const codes = [String(memberNo + 1), String(memberNo + 2)];
        const cols = "metric_date,user_id,ord_pv,max_pv,min_pv";
        const dailyRes = await dailyOnly(supabase.from("nrc_daily_metrics").select(cols).eq("owner_id", me.id).in("user_id", codes).gte("metric_date", dates[0]).lte("metric_date", nextDate(last)));
        if (dailyRes.error) throw dailyRes.error;
        let finals = null;
        if (!state.noKind) {
          const finalRes = await supabase.from("nrc_daily_metrics").select(cols).eq("owner_id", me.id).eq("record_kind", "final").in("user_id", codes).gte("metric_date", dates[0]).lte("metric_date", last);
          if (finalRes.error) throw finalRes.error;
          finals = finalRes.data || [];
        }
        const summaries = weekSummaries(buildGrid(dailyRes.data || [], [{ code: String(memberNo), name: "", s1: codes[0], s2: codes[1] }], dates, "total", finals), dates);
        const today = kstDate(new Date());
        const value = (v) => (v == null ? "-" : number(v));
        const tag = (pair, index) => {
          const name = lineNames(pair[0], pair[1])[index];
          return name ? `<small class="rc-lt">${name}</small>` : "";
        };
        box.innerHTML = summaries
          .map((w) => {
            const done = w.to < today;
            const head = `<h3>${w.round}주차 <small>${mdText(w.from)} ~ ${mdText(w.to)}</small> <span class="rc-badge${done ? "" : " rc-badge-wait"}">${done ? "완료" : "진행 중"}</span></h3>`;
            if (!done) return `<article class="rc-week">${head}<p class="help">마감일(${mdText(w.to)})이 지나면 마감 전·후 값이 여기에 나타납니다.</p></article>`;
            const afterCaption = w.afterStrict ? `${mdText(nextDate(w.to))} 새벽 최종마감` : "다음 날 기록";
            const line = (label, code, i) => `<tr><th>${label}<small>${code}</small></th><td class="num">${value(w.before[i])}${tag(w.before, i)}</td><td class="num">${value(w.after[i])}${tag(w.after, i)}</td></tr>`;
            const empty = [...w.before, ...w.after].every((v) => v == null);
            return `<article class="rc-week">${head}<table class="rc-table"><thead><tr><th></th><th class="num">마감 전<small>${mdText(w.to)} 저녁</small></th><th class="num">마감 후<small>${afterCaption}</small></th></tr></thead><tbody>${line("서브1", codes[0], 0)}${line("서브2", codes[1], 1)}</tbody></table>${empty ? '<p class="help">이 주차는 기록이 없습니다.</p>' : ""}</article>`;
          })
          .join("");
      } catch (error) {
        box.innerHTML = `<p class="error" style="padding:12px">주차별 기록을 불러오지 못했습니다: ${safe(error.message || error)}</p>`;
      }
    };
    const showPane = (name) => {
      [["Day", "rcGridPane", "day"], ["Week", "rcWeekPane", "week"], ["One", "rcDayPane", "one"], ["Growth", "rcGrowthPane", "growth"]].forEach(([tab, pane, key]) => {
        $(`rcTab${tab}`).classList.toggle("active", key === name);
        $(pane).hidden = key !== name;
      });
      if (name === "week") drawWeeks();
      if (name === "growth") {
        // 성장 분석(growth-view.js): 매출 기록실의 월별·년별·그래프를 우리 기록으로 본다.
        growth ||= growthPane($("rcGrowthPane"), {
          people: () => peopleOf().map((p) => ({ code: p.code, name: p.name, s1: p.s1?.user_id || "", s2: p.s2?.user_id || "" })),
          load: (codes, dates) => loadMonth(state.account, codes, dates),
          today: kstDate(new Date()),
        });
        growth.draw();
      }
    };
    let growth = null;
    $("rcTabDay").onclick = () => showPane("day");
    $("rcTabWeek").onclick = () => showPane("week");
    $("rcTabOne").onclick = () => showPane("one");
    $("rcTabGrowth").onclick = () => showPane("growth");
    $("rcWeekMonth").onchange = () => {
      week.month = $("rcWeekMonth").value || week.month;
      drawWeeks();
    };
    $("rcWeekPrev").onclick = () => {
      week.month = shiftMonth(week.month || kstDate(new Date()).slice(0, 7), -1);
      drawWeeks();
    };
    $("rcWeekNext").onclick = () => {
      week.month = shiftMonth(week.month || kstDate(new Date()).slice(0, 7), 1);
      drawWeeks();
    };
    $("rcSignal").onchange = () => {
      grid.signal = $("rcSignal").checked;
      try { localStorage.setItem("nrc.records.signal", grid.signal ? "1" : "0"); } catch {}
      drawGrid();
    };
    $("rcMetric").onchange = () => {
      grid.metric = $("rcMetric").value;
      drawGrid();
    };
    $("rcMonth").onchange = () => {
      grid.month = $("rcMonth").value;
      drawGrid();
    };
    // ---- NRC에서 이름으로 찾기 ----
    // 이 PC의 NRC Sync가 NRC 회원검색으로 내 산하 회원(10단계 밖 포함)을 찾아 현재 매출 값을 읽어 온다. 저장하지는 않는다.
    const lookups = [];
    const plain = (value) => (value == null ? '<span class="rc-na">미수집</span>' : number(value));
    const payLabel = (payDate) => (/^\d{8}$/.test(payDate || "") ? `${payDate.slice(0, 4)}-${payDate.slice(4, 6)}-${payDate.slice(6)}` : payDate || "-");
    const renderLookups = () => {
      $("rcLookup").innerHTML = lookups
        .map((item, index) => {
          const body = item.members.length
            ? item.members
                .map((m) =>
                  m.error
                    ? `<tr><td>${safe(m.role)}</td><td>${safe(maskNo(m.userId))}</td><td colspan="7" class="rc-na">조회 실패: ${safe(m.error)}</td></tr>`
                    : `<tr><td>${safe(m.role)}</td><td>${safe(maskNo(m.memberNo || m.userId))}</td><td>${safe(m.rankNewName || m.rankName || "-")}</td><td>${safe(m.sponsorName || "-")}</td><td class="num">${number(m.ordPv)}</td><td class="num">${number(m.maxPv)}</td><td class="num">${number(m.minPv)}</td><td class="num">${plain(m.realLines)}</td><td class="num">${plain(m.consumerTotalLines)}</td></tr>`,
                )
                .join("")
            : `<tr><td colspan="9" class="help">내 산하 회원 중 "${safe(item.name)}"을(를) 찾지 못했습니다. 이름이 정확한지 확인해 주세요.</td></tr>`;
          const more = item.total > item.members.length ? ` · 일치 ${number(item.total)}명 중 ${number(item.members.length)}명만 표시` : "";
          const groups = [...new Set(item.members.filter((m) => m.group).map((m) => String(m.group)))];
          const recordedCodes = new Set(groupPeople(state.rows).people.map((p) => p.code));
          const registerButtons = groups
            .map((group) => {
              const rows = item.members.filter((m) => String(m.group) === group);
              const label = groups.length > 1 ? ` ${safe(maskNo(rows.find((m) => m.memberNo)?.memberNo || group))}` : "";
              if (rows.some((m) => m.error)) return `<span class="help">${label} 일부 코드를 읽지 못해 등록할 수 없습니다. 다시 찾아 주세요.</span>`;
              if (recordedCodes.has(group)) return `<span class="help">${label} 이미 매일 기록되는 사람입니다.</span>`;
              if (isTracked(group)) return `<span class="help">${label} 표에 등록됨 ✓ — 다음 수집부터 매일 기록됩니다.</span>`;
              return `<button class="compact" type="button" data-rc-register="${index}:${safe(group)}">표에 등록${label}</button>`;
            })
            .join("");
          const actions = registerButtons ? `<div class="rc-lookup-actions">${registerButtons}</div>` : "";
          return `<div class="rc-lookup"><div class="rc-lookup-head"><b>NRC 검색: ${safe(item.name)}</b><span class="help">${payLabel(item.payDate)} 마감차수 기준 · ${new Date(item.at).toLocaleTimeString("ko-KR")} 조회${more}</span><a href="#" data-rc-lookup-del="${index}" title="닫기">×</a></div><div class="rc-wrap"><table class="rc-table"><thead><tr><th>구분</th><th>회원번호</th><th>직급</th><th>후원인</th><th class="num">본인NV</th><th class="num">대실적</th><th class="num">소실적</th><th class="num">실회선</th><th class="num">총회선</th></tr></thead><tbody>${body}</tbody></table></div>${actions}</div>`;
        })
        .join("");
      $("rcLookup").querySelectorAll("[data-rc-register]").forEach((button) => {
        button.onclick = () => {
          const [index, group] = button.dataset.rcRegister.split(":");
          registerGroup(Number(index), group);
        };
      });
      $("rcLookup").querySelectorAll("[data-rc-lookup-del]").forEach((link) => {
        link.onclick = (event) => {
          event.preventDefault();
          lookups.splice(Number(link.dataset.rcLookupDel), 1);
          renderLookups();
        };
      });
    };
    // 찾은 사람(본·서브1·서브2)을 표에 등록한다. 수집기가 다음 수집부터 함께 조회해 매일 기록한다.
    const registerGroup = (index, group) => registerFound(lookups[index], group);
    const registerFound = async (item, group, quiet = false) => {
      const members = (item?.members || []).filter((m) => String(m.group) === String(group));
      if (!members.length || members.some((m) => m.error)) return false;
      const account = item.sourceAccountId || state.account;
      if (account !== state.account) {
        $("rcError").textContent = "지금 보고 있는 계정과 다른 계정으로 찾은 결과라 등록할 수 없습니다. 같은 계정에서 다시 찾아 주세요.";
        return false;
      }
      $("rcError").textContent = "";
      const rows = members.map((m) => ({
        owner_id: me.id,
        source_account_id: account,
        user_id: String(m.userId),
        user_name: m.userName || item.name,
        rank_cd: m.rankCd || null,
        rank_name: m.rankNewName || m.rankName || null,
        role: m.role,
        group_id: String(group),
      }));
      try {
        const { error } = await supabase.from("nrc_tracked_members").upsert(rows, { onConflict: "owner_id,source_account_id,user_id" });
        if (error) throw error;
        const ids = new Set(rows.map((row) => row.user_id));
        state.tracked = [...state.tracked.filter((row) => !ids.has(String(row.user_id))), ...rows.map(({ user_id, user_name, rank_cd, rank_name, role, group_id }) => ({ user_id, user_name, rank_cd, rank_name, role, group_id }))];
        if (!grid.codes.includes(String(group))) grid.codes.push(String(group));
        if (quiet) {
          saveTabs();
          return true;
        }
        grid.active = String(group);
        saveTabs();
        renderGridPickers();
        drawGrid();
        renderLookups();
        $("rcLookupStatus").textContent = `표에 등록했습니다. 다음 수집부터 함께 조회해 기록하고, 첫 기록은 등록 뒤 저녁(18~24시) 수집을 마친 다음 날 오전 6시 30분 이후에 생깁니다.${treeNote(queueTrees([String(group)]))}`;
      } catch (error) {
        const message = String(error.message || error);
        $("rcError").textContent = /nrc_tracked_members|schema cache|does not exist/.test(message)
          ? "표에 등록하는 기능이 아직 준비되지 않았습니다. Supabase에서 RUN_052_TRACKED_MEMBERS.sql을 한 번 실행해야 합니다."
          : `표에 등록하지 못했습니다: ${message}`;
        return false;
      }
      return true;
    };
    let lookingUp = false;
    // ---- 하위 계보에서 여러 명 한 번에 등록 ----
    // 기준 회원 한 명의 아래 10단계를 서버 대기열 kind='subtree'(내 계보도 "10단계 밖 하위 보기"와 같은 작업, 로그인 1회)로 가져와
    // 아직 기록되지 않는 사람을 체크 목록으로 보여 주고, 고른 사람의 본·서브1·서브2를 한 번에 nrc_tracked_members에 등록한다.
    // 가져온 계보는 내 계보도와 같은 저장소(최근 5개)에 넣어 두어 다시 가져오지 않고 쓸 수 있다.
    const TRACK_LIMIT = 150; // 수집기가 한 번에 조회하는 등록 코드 수(scrape_tracked_members limit)
    const subKey = savedViewsKey(me.id);
    syncViewsFromServer(me.id); // 서버에 보관된 계보도도 이름 찾기(resolveNames)·라인 탭에 쓰도록 합친다
    const sub = { view: null, picked: new Set(), busy: false };
    const subTaken = () => new Set([...groupPeople(state.rows).people.map((p) => p.code), ...state.rows.map((r) => String(r.user_id)), ...state.tracked.map((r) => String(r.group_id || r.user_id)), ...state.tracked.map((r) => String(r.user_id))]);
    const subCandidates = () => {
      if (!sub.view) return [];
      const taken = subTaken();
      const rest = subtreeGroups(sub.view.rstLst).filter((g) => !g.codes.some((c) => taken.has(c.userId)));
      const q = $("rcSubFilter").value.trim();
      return q ? rest.filter((g) => matchPeople([{ code: g.code, name: g.name }], q).length) : rest;
    };
    const subSaleOf = (id) => {
      const m = (sub.view?.members || []).find((row) => String(row.userId) === String(id));
      return m ? Number(m.ordPv || 0) + Number(m.maxPv || 0) + Number(m.minPv || 0) : null;
    };
    const renderSub = () => {
      const views = loadViews(subKey);
      $("rcSubBaseList").innerHTML = peopleOf().map((p) => `<option value="${safe(p.name || p.code)} (${safe(maskNo(p.code))})"></option>`).join("");
      $("rcSubSaved").innerHTML = views.length
        ? `<span class="help">이미 가져온 하위:</span>${views.map((v) => `<button type="button" class="secondary compact${sub.view && String(sub.view.rootId) === String(v.rootId) ? " active" : ""}" data-rc-subview="${safe(v.rootId)}">${safe(v.rootName || maskNo(v.rootId))} ${safe(maskNo(v.rootId))} · ${safe(v.fetchedAt ? new Date(v.fetchedAt).toLocaleDateString("ko-KR") : "")}</button>`).join("")}`
        : "";
      $("rcSubSaved").querySelectorAll("[data-rc-subview]").forEach((button) => {
        button.onclick = () => {
          sub.view = loadViews(subKey).find((v) => String(v.rootId) === button.dataset.rcSubview) || null;
          sub.picked.clear();
          $("rcSubFilter").value = "";
          renderSub();
        };
      });
      $("rcSubPick").hidden = !sub.view;
      if (!sub.view) return;
      const all = subtreeGroups(sub.view.rstLst);
      const list = subCandidates();
      const taken = subTaken();
      const fresh = all.filter((g) => !g.codes.some((c) => taken.has(c.userId))).length;
      $("rcSubInfo").textContent = `${sub.view.rootName || ""} ${maskNo(sub.view.rootId)} 기준 ${all.length}명 중 아직 기록하지 않는 사람 ${fresh}명`;
      $("rcSubList").innerHTML = list.length
        ? list
            .map((g) => {
              const sale = g.codes.filter((c) => c.role !== "본").map((c) => subSaleOf(c.userId)).filter((v) => v != null);
              return `<label class="rc-bulk-row"><input type="checkbox" data-rc-sub="${safe(g.code)}"${sub.picked.has(g.code) ? " checked" : ""}><b>${safe(g.name || maskNo(g.code))}</b><small>${safe(maskNo(g.code))} · ${g.depth}단계${g.rankName ? ` · ${safe(g.rankName)}` : ""}${g.codes.length === 1 ? " · 단독" : ""}${sale.length ? ` · ${number(sale.reduce((a, b) => a + b, 0))}` : ""}</small></label>`;
            })
            .join("")
        : `<p class="help">${$("rcSubFilter").value.trim() ? "맞는 사람이 없습니다." : "이 하위의 사람은 모두 이미 기록하고 있습니다."}</p>`;
      $("rcSubList").querySelectorAll("[data-rc-sub]").forEach((box) => {
        box.onchange = () => {
          if (box.checked) sub.picked.add(box.dataset.rcSub);
          else sub.picked.delete(box.dataset.rcSub);
          syncSub();
        };
      });
      syncSub();
    };
    const subPickedGroups = () => {
      const taken = subTaken();
      return sub.view ? subtreeGroups(sub.view.rstLst).filter((g) => sub.picked.has(g.code) && !g.codes.some((c) => taken.has(c.userId))) : [];
    };
    const syncSub = () => {
      const shown = subCandidates().map((g) => g.code);
      const picked = subPickedGroups();
      const used = new Set(state.tracked.map((r) => String(r.user_id))).size;
      const adding = picked.reduce((n, g) => n + g.codes.length, 0);
      const over = used + adding > TRACK_LIMIT;
      $("rcSubAdd").disabled = !picked.length || over || sub.busy;
      $("rcSubAdd").textContent = picked.length ? `선택한 ${picked.length}명 표에 등록` : "선택한 사람 표에 등록";
      $("rcSubAll").checked = shown.length > 0 && shown.every((code) => sub.picked.has(code));
      $("rcSubAll").disabled = !shown.length;
      if (over) $("rcError").textContent = `등록 회원은 코드 ${TRACK_LIMIT}개(본·서브 포함, 약 ${Math.floor(TRACK_LIMIT / 3)}명)까지 매일 기록할 수 있습니다. 지금 ${used}개 + 고른 ${adding}개라 넘칩니다. 고른 사람을 줄여 주세요.`;
      else if (/^등록 회원은 코드/.test($("rcError").textContent)) $("rcError").textContent = "";
    };
    $("rcSubFilter").oninput = renderSub;
    $("rcSubAll").onchange = () => {
      const shown = subCandidates().map((g) => g.code);
      if ($("rcSubAll").checked) shown.forEach((code) => sub.picked.add(code));
      else shown.forEach((code) => sub.picked.delete(code));
      renderSub();
    };
    // 기준 회원 정하기: 기록 목록의 사람(이름·번호)이면 그 본코드, 7자리 번호면 그 번호, 아니면 NRC 이름 찾기로 한 사람일 때만.
    const subBase = async (text) => {
      const found = matchPeople(peopleOf(), text);
      if (found.length === 1) return { userId: found[0].code, userName: found[0].name || "", rankCd: found[0].main?.rank_cd || "" };
      if (found.length > 1) throw Error(`"${text}"와 일치하는 사람이 ${found.length}명입니다. 목록에서 골라 주세요.`);
      const digits = text.replace(/\D/g, "");
      if (/^\d{7,}$/.test(text.trim())) return { userId: digits, userName: "", rankCd: "" };
      if (!tools.lookupMember) throw Error("NRC 검색을 사용할 수 없습니다. 페이지를 새로고침해 주세요.");
      $("rcLookupStatus").textContent = `기준 회원 "${text}"을(를) NRC에서 찾는 중입니다(30초~1분)...`;
      const result = await tools.lookupMember(text, state.account, () => {});
      const members = (result.members || []).filter((m) => !m.error && /^\d+$/.test(String(m.userId || "")));
      const mains = members.filter((m) => m.role === "본" || m.role === "단독");
      if (mains.length !== 1) throw Error(mains.length ? `"${text}" 이름이 ${mains.length}명입니다. 7자리 회원번호로 입력해 주세요.` : `내 산하에서 "${text}"을(를) 찾지 못했습니다.`);
      return { userId: String(mains[0].userId), userName: mains[0].userName || text, rankCd: mains[0].rankCd || "" };
    };
    $("rcSubFetch").onclick = async () => {
      const text = $("rcSubBase").value.trim(); // "이름 (*번호)"도 matchPeople이 받는다
      if (!text || sub.busy) return;
      if (!tools.fetchSubtree) {
        $("rcError").textContent = "하위 가져오기를 사용할 수 없습니다. 페이지를 새로고침해 주세요.";
        return;
      }
      sub.busy = true;
      $("rcSubFetch").disabled = true;
      $("rcError").textContent = "";
      try {
        const base = await subBase(text);
        const label = `${base.userName} ${maskNo(base.userId)}`.trim();
        $("rcLookupStatus").textContent = `${label} 아래 계보를 요청하는 중입니다...`;
        const result = await tools.fetchSubtree(base, state.account, (step) => {
          $("rcLookupStatus").textContent = step === "running" ? `${label}: 수집 PC가 NRC에서 계보와 매출을 읽는 중입니다(1~5분)...` : `${label}: 수집 PC를 기다리는 중입니다...`;
        });
        if (!Array.isArray(result?.rstLst) || !result.rstLst.length) throw Error("NRC에서 계보를 받지 못했습니다.");
        const view = {
          rootId: String(result.rootId || base.userId),
          rootName: result.rootName || base.userName || "",
          rankCd: base.rankCd || "",
          sourceAccountId: result.sourceAccountId || state.account,
          fetchedAt: new Date().toISOString(),
          payDate: result.payDate || "",
          total: Number(result.total || result.rstLst.length),
          salesCount: Number(result.salesCount ?? (result.members || []).length),
          rstLst: result.rstLst,
          members: result.members || [],
        };
        saveViews(subKey, upsertView(loadViews(subKey), view));
        sub.view = view;
        sub.picked.clear();
        $("rcSubFilter").value = "";
        $("rcLookupStatus").textContent = `${label} 아래 ${number(view.total)}명을 가져왔습니다. 등록할 사람을 고르세요.`;
      } catch (error) {
        $("rcLookupStatus").textContent = "";
        $("rcError").textContent = `하위를 가져오지 못했습니다: ${error?.message || error}`;
      } finally {
        sub.busy = false;
        $("rcSubFetch").disabled = false;
        renderSub();
      }
    };
    // 하위 계보 사람들(subtreeGroups 묶음)을 본·서브1·서브2째 nrc_tracked_members에 등록하고 탭을 붙인다. 실패하면 던진다.
    const registerGroups = async (groups) => {
      const account = state.account;
      const rows = groups.flatMap((g) =>
        g.codes.map((c) => ({ owner_id: me.id, source_account_id: account, user_id: c.userId, user_name: g.name, rank_cd: c.rankCd || null, rank_name: c.rankName || null, role: c.role, group_id: g.code })),
      );
      const { error } = await supabase.from("nrc_tracked_members").upsert(rows, { onConflict: "owner_id,source_account_id,user_id" });
      if (error) {
        const message = String(error.message || error);
        throw Error(/nrc_tracked_members|schema cache|does not exist/.test(message) ? "등록 기능이 아직 준비되지 않았습니다(RUN_052_TRACKED_MEMBERS.sql 필요)" : message);
      }
      const ids = new Set(rows.map((r) => r.user_id));
      state.tracked = [...state.tracked.filter((r) => !ids.has(String(r.user_id))), ...rows.map(({ user_id, user_name, rank_cd, rank_name, role, group_id }) => ({ user_id, user_name, rank_cd, rank_name, role, group_id }))];
      for (const g of groups) if (!grid.codes.includes(g.code)) grid.codes.push(g.code);
    };
    $("rcSubAdd").onclick = async () => {
      const groups = subPickedGroups();
      if (!groups.length || sub.busy) return;
      const account = sub.view.sourceAccountId || state.account;
      if (account !== state.account) {
        $("rcError").textContent = `이 하위는 NRC 계정 ${account}로 가져온 것이라 지금 계정(${state.account})에는 등록할 수 없습니다. 계정을 바꾸거나 다시 가져와 주세요.`;
        return;
      }
      sub.busy = true;
      $("rcSubAdd").disabled = true;
      $("rcError").textContent = "";
      try {
        await registerGroups(groups);
        grid.active = ALL;
        sub.picked.clear();
        saveTabs();
        renderGridPickers();
        drawGrid();
        $("rcLookupStatus").textContent = `${groups.length}명(${groups.map((g) => g.name).join(", ")})을 표에 등록했습니다. 다음 수집부터 매일 기록되고, 첫 기록은 등록 뒤 저녁(18~24시) 수집을 마친 다음 날 오전 6시 30분 이후에 생깁니다.${treeNote(queueTrees(groups.map((g) => g.code)))}`;
      } catch (error) {
        $("rcError").textContent = `표에 등록하지 못했습니다: ${error.message || error}`;
      } finally {
        sub.busy = false;
        renderSub();
      }
    };
    // ---- 사람 추가: 이름 여러 개를 한 칸에 ----
    // 기록에 있는 사람은 바로 탭에 붙이고, 없는 사람은 ① 이미 가져온 하위 계보(로그인 없이) ② NRC 이름 찾기(한 명씩) 순서로 찾아
    // 한 사람으로 정해지면 본·서브1·서브2를 nrc_tracked_members에 등록한다. 동명이인은 결과 카드로 남겨 직접 고르게 하고,
    // 못 찾은 이름은 입력 칸에 남긴다. 아래 칩(기록에 있지만 탭에 없는 사람)을 누르면 이름이 칸에 들어간다.
    const renderBulk = () => {
      const typed = new Set(splitNames($("rcAddNames").value));
      const rest = peopleOf().filter((p) => !grid.codes.includes(p.code));
      $("rcAddChips").innerHTML = rest.length
        ? `<span class="help">기록에 있는 사람:</span>${rest.map((p) => `<button type="button" class="rc-chip${typed.has(p.name || p.code) ? " on" : ""}" data-rc-chip="${safe(p.name || p.code)}" title="${safe(maskNo(p.code))}">${safe(p.name || maskNo(p.code))}</button>`).join("")}<button type="button" class="rc-chip all" data-rc-chipall>모두 넣기</button>`
        : "";
      $("rcAddChips").querySelectorAll("[data-rc-chip]").forEach((chip) => {
        chip.onclick = () => {
          const names = splitNames($("rcAddNames").value);
          const name = chip.dataset.rcChip;
          $("rcAddNames").value = (names.includes(name) ? names.filter((n) => n !== name) : [...names, name]).join(", ");
          renderBulk();
          $("rcAddNames").focus();
        };
      });
      const all = $("rcAddChips").querySelector("[data-rc-chipall]");
      if (all) all.onclick = () => {
        const names = splitNames($("rcAddNames").value);
        $("rcAddNames").value = [...names, ...rest.map((p) => p.name || p.code).filter((n) => !names.includes(n))].join(", ");
        renderBulk();
      };
    };
    $("rcAddNames").oninput = renderBulk;
    $("rcAddNames").onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        $("rcAddRun").click();
      }
    };
    // 동명이인: 회원번호(*893496)·직급을 보여 주고 눌러서 고른다. 기록 목록이면 탭 추가, 가져온 하위면 표에 등록.
    let pending = [];
    const renderPick = () => {
      $("rcPick").innerHTML = pending.length
        ? `<div class="rc-pick"><b>같은 이름이 여러 명입니다. 회원번호를 보고 골라 주세요.</b>${pending
            .map((item, i) => `<div class="rc-pick-row"><span>${safe(item.name)}</span>${item.choices.map((c, j) => `<button type="button" class="rc-chip" data-rc-pick="${i}:${j}">${safe(maskNo(c.code))}${c.rankName ? ` · ${safe(c.rankName)}` : ""}${c.depth != null ? ` · ${c.depth}단계` : ""}${c.sponsor ? ` · 후원 ${safe(c.sponsor)}` : ""}${{ view: " · 하위", list: " · 기록", nrc: " · NRC" }[item.kind] || ""}${c.taken ? " · 기록 중" : ""}</button>`).join("")}<a href="#" data-rc-pickdrop="${i}" title="이 이름 빼기">×</a></div>`)
            .join("")}</div>`
        : "";
      $("rcPick").querySelectorAll("[data-rc-pick]").forEach((button) => {
        button.onclick = async () => {
          const [i, j] = button.dataset.rcPick.split(":").map(Number);
          const item = pending[i];
          const choice = item?.choices[j];
          if (!choice) return;
          button.disabled = true;
          try {
            if (item.kind === "nrc") {
              if (choice.broken) throw Error("이 사람의 일부 코드를 읽지 못했습니다. 다시 찾아 주세요");
              if (choice.taken) {
                if (!grid.codes.includes(choice.code)) grid.codes.push(choice.code);
              } else {
                const n = item.item.members.filter((m) => String(m.group) === choice.code).length;
                if (trackedCount() + n > TRACK_LIMIT) throw Error(`등록 한도(코드 ${TRACK_LIMIT}개)를 넘습니다`);
                if (!(await registerFound(item.item, choice.code, true))) throw Error($("rcError").textContent || "등록 실패");
              }
            } else if (item.kind === "view") {
              if (trackedCount() + choice.group.codes.length > TRACK_LIMIT) throw Error(`등록 한도(코드 ${TRACK_LIMIT}개)를 넘습니다`);
              await registerGroups([choice.group]);
            } else if (!grid.codes.includes(choice.code)) grid.codes.push(choice.code);
            pending.splice(i, 1);
            $("rcAddNames").value = splitNames($("rcAddNames").value).filter((n) => n !== item.name).join(", ");
            $("rcLookupStatus").textContent = `${item.name} ${maskNo(choice.code)}을(를) ${item.kind !== "list" && !choice.taken ? "표에 등록했습니다. 다음 수집부터 매일 기록됩니다." : "탭에 추가했습니다."}${treeNote(queueTrees([choice.code]))}`;
            saveTabs();
            renderGridPickers();
            drawGrid();
          } catch (error) {
            $("rcError").textContent = `추가하지 못했습니다: ${error.message || error}`;
            button.disabled = false;
          }
          renderPick();
          renderBulk();
        };
      });
      $("rcPick").querySelectorAll("[data-rc-pickdrop]").forEach((link) => {
        link.onclick = (event) => {
          event.preventDefault();
          pending.splice(Number(link.dataset.rcPickdrop), 1);
          renderPick();
        };
      });
    };
    let addStop = false;
    $("rcAddStop").onclick = () => {
      addStop = true;
      $("rcAddStop").disabled = true;
      $("rcLookupStatus").textContent = "지금 찾는 사람까지만 마치고 멈춥니다...";
    };
    const trackedCount = () => new Set(state.tracked.map((r) => String(r.user_id))).size;
    // 기록 탭에 추가한 사람마다 아래 10단계 계보를 내 계보도로 가져온다(앱 전체 대기열, 오늘 이미 가져온 사람은 건너뜀).
    const queueTrees = (codes) => {
      if (!tools.fetchSubtree) return 0;
      const all = peopleOf();
      const members = [...new Set(codes.map(String))]
        .filter((c) => /^\d+$/.test(c))
        .map((c) => ({ userId: c, userName: all.find((p) => p.code === c)?.name || "", sourceAccountId: state.account }));
      return enqueueSubtrees(me.id, tools.fetchSubtree, members);
    };
    const treeNote = (n) => (n ? ` 내 계보도에 ${n}명의 계보도(아래 10단계)를 차례로 가져옵니다.` : "");
    $("rcAddRun").onclick = async () => {
      const names = splitNames($("rcAddNames").value);
      if (!names.length || lookingUp) return;
      lookingUp = true;
      addStop = false;
      const tabsBefore = grid.codes.slice();
      $("rcAddRun").disabled = true;
      $("rcError").textContent = "";
      const plan = resolveNames(names, peopleOf(), loadViews(subKey).filter((v) => !v.sourceAccountId || v.sourceAccountId === state.account), subTaken());
      const done = { tab: [], added: [], already: [], pick: plan.ambiguous.map((x) => x.name), missing: [], failed: [], limit: [] };
      pending = plan.ambiguous;
      renderPick();
      for (const { name, code } of plan.inList) {
        if (!grid.codes.includes(code)) grid.codes.push(code);
        done.tab.push(name);
      }
      const canTrack = (n) => trackedCount() + n <= TRACK_LIMIT;
      if (plan.fromViews.length) {
        const ok = plan.fromViews.filter((x) => canTrack(x.group.codes.length));
        done.limit.push(...plan.fromViews.filter((x) => !ok.includes(x)).map((x) => x.name));
        // 한도는 한 사람씩 다시 확인한다(앞 사람이 등록되면 남은 칸이 줄어든다).
        const fit = [];
        let used = trackedCount();
        for (const x of ok) {
          if (used + x.group.codes.length > TRACK_LIMIT) {
            done.limit.push(x.name);
            continue;
          }
          used += x.group.codes.length;
          fit.push(x);
        }
        if (fit.length) {
          try {
            await registerGroups(fit.map((x) => x.group));
            done.added.push(...fit.map((x) => x.name));
          } catch (error) {
            done.failed.push(...fit.map((x) => `${x.name}(${error.message || error})`));
          }
        }
      }
      const left = [];
      if (plan.nrc.length && !tools.lookupMember) done.failed.push(...plan.nrc.map((n) => `${n}(NRC 검색을 쓸 수 없음)`));
      else {
        $("rcAddStop").hidden = false;
        $("rcAddStop").disabled = false;
        const recorded = new Set(groupPeople(state.rows).people.map((p) => p.code));
        for (let i = 0; i < plan.nrc.length; i += 1) {
          const name = plan.nrc[i];
          if (addStop) {
            left.push(...plan.nrc.slice(i));
            break;
          }
          const head = `NRC ${i + 1}/${plan.nrc.length} "${name}"`;
          $("rcLookupStatus").textContent = `${head} 찾기 요청을 보내는 중입니다...`;
          try {
            const result = await tools.lookupMember(name, state.account, (phase) => {
              const text = { queued: "수집 PC가 요청을 받는 중입니다...", running: "NRC에서 찾는 중입니다(30초~1분)...", local: "이 PC의 NRC Sync로 찾는 중입니다(30초~1분)..." }[phase];
              if (text) $("rcLookupStatus").textContent = `${head} ${text}`;
            });
            const item = { name: result.name || name, payDate: result.payDate, total: result.total || 0, members: result.members || [], sourceAccountId: result.sourceAccountId || state.account, at: Date.now() };
            const groups = [...new Set(item.members.filter((m) => m.group).map((m) => String(m.group)))];
            if (!groups.length) {
              done.missing.push(name);
              continue;
            }
            if (groups.length > 1 && item.total <= item.members.length) {
              // NRC 동명이인: 노란 상자에 회원번호·직급·후원인으로 보여 주고 눌러서 등록한다.
              pending.push({
                name,
                kind: "nrc",
                item,
                choices: groups.map((g) => {
                  const main = item.members.find((m) => String(m.group) === g && (m.role === "본" || m.role === "단독")) || item.members.find((m) => String(m.group) === g);
                  return { code: g, rankName: main?.rankNewName || main?.rankName || "", sponsor: main?.sponsorName || "", taken: recorded.has(g) || isTracked(g), broken: item.members.some((m) => String(m.group) === g && m.error) };
                }),
              });
              renderPick();
              done.pick.push(name);
              continue;
            }
            if (groups.length > 1) {
              lookups.unshift(item); // 일치가 너무 많아 일부만 받은 경우는 표 카드로 보여 준다.
              done.pick.push(name);
              continue;
            }
            const group = groups[0];
            if (recorded.has(group) || isTracked(group)) {
              if (!grid.codes.includes(group)) grid.codes.push(group);
              done.already.push(name);
              continue;
            }
            if (!canTrack(item.members.filter((m) => String(m.group) === group).length)) {
              lookups.unshift(item);
              done.limit.push(name);
              continue;
            }
            if (await registerFound(item, group, true)) done.added.push(name);
            else {
              lookups.unshift(item);
              done.failed.push(name);
            }
          } catch (error) {
            done.failed.push(`${name}(${error.message || error})`);
          }
        }
      }
      lookingUp = false;
      $("rcAddRun").disabled = false;
      $("rcAddStop").hidden = true;
      const treeCount = queueTrees(grid.codes.filter((c) => !tabsBefore.includes(c)));
      const keep = [...done.pick, ...done.missing, ...done.failed.map((n) => n.replace(/\(.*$/, "")), ...done.limit, ...left];
      $("rcAddNames").value = names.filter((n) => keep.includes(n)).join(", ");
      saveTabs();
      renderGridPickers();
      drawGrid();
      renderLookups();
      renderBulk();
      const parts = [];
      if (done.tab.length) parts.push(`탭에 추가 ${done.tab.length}명`);
      if (done.added.length) parts.push(`새로 표에 등록 ${done.added.length}명(${done.added.join(", ")})`);
      if (done.already.length) parts.push(`이미 기록 중 ${done.already.length}명(탭에 추가)`);
      if (done.pick.length) parts.push(`같은 이름이 여러 명 ${done.pick.length}명(${done.pick.join(", ")}) — 회원번호를 보고 골라 주세요`);
      if (done.missing.length) parts.push(`못 찾음 ${done.missing.length}명(${done.missing.join(", ")})`);
      if (done.limit.length) parts.push(`등록 한도(코드 ${TRACK_LIMIT}개) 초과 ${done.limit.length}명(${done.limit.join(", ")})`);
      if (done.failed.length) parts.push(`오류 ${done.failed.length}명(${done.failed.join(", ")})`);
      if (left.length) parts.push(`멈춤으로 남은 ${left.length}명`);
      $("rcLookupStatus").textContent = `${parts.join(" · ") || "처리한 이름이 없습니다."}${done.added.length ? ". 새로 등록한 사람은 다음 수집부터 매일 기록됩니다." : ""}${$("rcAddNames").value ? " 남은 이름은 입력 칸에 그대로 두었습니다." : ""}${treeNote(treeCount)}`;
      if (!$("rcAddNames").value && !done.pick.length) $("rcAddBox").hidden = true;
    };
    $("rcSubBase").onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        $("rcSubFetch").click();
      }
    };
    $("rcGridCsv").onclick = () => {
      if (!grid.last) return;
      const blob = new Blob([toGridCsv(grid.last.data, grid.last.people, grid.last.metricLabel)], { type: "text/csv;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `기록_날짜별_${grid.last.everyone ? "전체" : grid.last.people[0]?.name || ""}_${state.account}_${grid.month}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    // 하루 보기에서 계정이나 날짜가 바뀌어 사람 목록이 달라지면 날짜별 보기 목록도 다시 만든다.
    const baseShowDay = showDay;
    showDay = async (account, date) => {
      const changedAccount = account !== state.account;
      await baseShowDay(account, date);
      syncAccount(state.account);
      if (changedAccount) await loadTracked();
      if (!grid.month) {
        grid.month = date.slice(0, 7);
        $("rcMonth").value = grid.month;
      }
      if (changedAccount || !grid.codes.length) resetGrid();
      else renderGridPickers();
    };
    await first(accounts[0]);
  } catch (error) {
    $("rcInfo").textContent = "";
    $("rcError").textContent = `기록을 불러오지 못했습니다: ${error.message || error}`;
  }
}
