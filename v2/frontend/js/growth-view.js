import { maskNo } from "./member-no.js?v=20261213-11";
// 기록 탭 "성장 분석": 파트너 사장님 매출 기록실의 성장 분석 화면(월별·년별·그래프)을 우리 기록으로 옮긴 것.
// 계산 규칙은 growth-logic.js(원본 lib/growth.ts·sales-signals.ts와 같은 규칙).
// ctx: { people(): [{code,name,s1,s2}], load(codes, dates) → Promise<{daily, final}>, today: "YYYY-MM-DD" }

import { buildSeries, signalFor, monthTotal, yearTotal, rate, monthRange, shiftMonth, closingDays, lastDay, monthClosings, GROWTH_DEFAULTS } from "./growth-logic.js?v=20261213-10";

const safe = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const number = (v) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("ko-KR"));
const pad = (n) => String(n).padStart(2, "0");
const SETTINGS_KEY = "nrc.records.growth";
const won = (v) => `${Math.round(v).toLocaleString("ko-KR")}`;

function datesOf(months) {
  return months.flatMap((m) => Array.from({ length: lastDay(m) }, (_, i) => `${m}-${pad(i + 1)}`));
}

// 월별 표 줄: 1~8일, 1차 마감, 9~15일, 2차 마감, 16~23일, 3차 마감, 24~31일, 4차(말일) 마감.
const SLOTS = [
  ...Array.from({ length: 8 }, (_, i) => ({ day: i + 1 })), { close: 1 },
  ...Array.from({ length: 7 }, (_, i) => ({ day: i + 9 })), { close: 2 },
  ...Array.from({ length: 8 }, (_, i) => ({ day: i + 16 })), { close: 3 },
  ...Array.from({ length: 8 }, (_, i) => ({ day: i + 24 })), { close: 4 },
];

function signalTitle(sig, unitLabel) {
  if (!sig.average && sig.average !== 0) return sig.reason;
  const hist = sig.history.map((h) => `${h.month} ${won(h.value)}`).join(", ");
  return `${unitLabel} ${won(sig.current)} · 과거 평균 ${won(sig.average)} · 차액 ${sig.difference >= 0 ? "+" : ""}${won(sig.difference)}${sig.percent !== null ? ` · 차이율 ${sig.percent >= 0 ? "+" : ""}${sig.percent.toFixed(1)}%` : ""} · 비교 ${sig.count}개월(${hist}) · ${sig.reason}`;
}

export function growthPane(host, ctx) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") || {}; } catch {}
  const thisMonth = ctx.today.slice(0, 7);
  const st = {
    mode: saved.mode || "month",
    from: shiftMonth(thisMonth, -2),
    to: thisMonth,
    color: saved.color !== false,
    months: saved.months === 6 ? 6 : GROWTH_DEFAULTS.months,
    percent: Number(saved.percent) || GROWTH_DEFAULTS.percent,
    minimum: Number(saved.minimum) || GROWTH_DEFAULTS.minimum,
    basis: saved.basis || "total",
    person: saved.person || "",
  };
  const save = () => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ mode: st.mode, color: st.color, months: st.months, percent: st.percent, minimum: st.minimum, basis: st.basis, person: st.person })); } catch {}
  };

  host.innerHTML = `<div class="view-tabs"><button type="button" data-gw-mode="month">월별</button><button type="button" data-gw-mode="year">년별</button><button type="button" data-gw-mode="graph">그래프</button></div>
<div class="rc-controls" style="flex-wrap:wrap">
  <label>사람<select id="gwPerson"></select></label>
  <label>시작 월<input id="gwFrom" type="month"></label><label>끝 월<input id="gwTo" type="month"></label>
  <label id="gwBasisBox">그래프 기준<select id="gwBasis"><option value="total">월별 최종마감 합계</option><option value="r1">1차 마감</option><option value="r2">2차 마감</option><option value="r3">3차 마감</option><option value="r4">4차(말일) 마감</option><option value="sum">서브1+서브2 월 합계</option></select></label>
</div>
<div class="rc-controls" id="gwColorBox" style="flex-wrap:wrap">
  <label class="check"><input id="gwColor" type="checkbox"> 매출 변화 색상</label>
  <label>비교<select id="gwMonths"><option value="3">직전 3개월</option><option value="6">직전 6개월</option></select></label>
  <label>차이율<input id="gwPercent" type="number" min="1" step="1" style="width:70px"> %</label>
  <label>최소 차액<input id="gwMinimum" type="number" min="0" step="10000" style="width:110px"></label>
</div>
<div class="error" id="gwError"></div>
<div class="rc-wrap" id="gwOut"><p class="help" style="padding:12px">불러오는 중...</p></div>
<p class="help" id="gwHelp"></p>`;
  const el = (id) => host.querySelector(`#${id}`);
  const live = () => host.isConnected;

  const fillPeople = () => {
    const people = ctx.people().filter((p) => p.s1 || p.s2);
    if (!people.find((p) => p.code === st.person)) st.person = people[0]?.code || "";
    el("gwPerson").innerHTML = people.length
      ? people.map((p) => `<option value="${safe(p.code)}"${p.code === st.person ? " selected" : ""}>${safe(maskNo(p.name || p.code))} (${safe(maskNo(p.s1 || "-"))} / ${safe(maskNo(p.s2 || "-"))})</option>`).join("")
      : '<option value="">기록된 사람이 없습니다</option>';
    return people;
  };

  const syncControls = () => {
    host.querySelectorAll("[data-gw-mode]").forEach((b) => b.classList.toggle("active", b.dataset.gwMode === st.mode));
    el("gwFrom").value = st.from;
    el("gwTo").value = st.to;
    el("gwColor").checked = st.color;
    el("gwMonths").value = String(st.months);
    el("gwPercent").value = st.percent;
    el("gwMinimum").value = st.minimum;
    el("gwBasis").value = st.basis;
    el("gwBasisBox").hidden = st.mode !== "graph";
    el("gwColorBox").hidden = st.mode === "graph";
    el("gwHelp").innerHTML = st.mode === "month"
      ? "같은 날짜의 누적실적(본인+대+소)과 최종마감을 달별로 나란히 봅니다. <b>월합계</b>는 그달 네 번 최종마감(8·15·23일·말일)의 합이며, 넷 중 하나라도 없으면 비워 둡니다(부분 합계를 완성된 합계로 보이지 않게). <b>증감률</b>은 표에서 바로 앞에 놓인 달 대비입니다. 색상은 같은 날짜 누적값을 직전 3/6개월 평균과 비교해 <b>차이율과 최소 차액을 모두</b> 넘으면 핑크(증가)·파랑(감소)으로 표시합니다(최소 2개월 자료 필요, 칸에 마우스를 올리면 근거)."
      : st.mode === "year"
        ? "연도별로 1~12월 월합계(그달 네 번 최종마감의 합)와 연합계를 봅니다. 연합계는 12개월이 모두 있어야 나오고, 증감률은 전년 대비입니다. 색상은 전년도 같은 달 말일 누적값과 비교합니다."
        : "선택한 기간의 달마다 값을 선으로 그립니다. 값이 없는 달은 선이 끊깁니다. 아래 표에 원래 숫자가 함께 나옵니다.";
  };

  let drawNo = 0;
  const draw = async () => {
    const no = ++drawNo;
    syncControls();
    const people = fillPeople();
    const person = people.find((p) => p.code === st.person);
    el("gwError").textContent = "";
    if (!person) {
      el("gwOut").innerHTML = '<p class="help" style="padding:12px">기록된 사람이 없습니다. 날짜별 보기에서 사람을 표에 올리면 여기서 볼 수 있습니다.</p>';
      return;
    }
    let months = monthRange(st.from, st.to);
    if (!months.length) {
      el("gwOut").innerHTML = '<p class="help" style="padding:12px">시작 월이 끝 월보다 늦거나 60개월을 넘습니다.</p>';
      return;
    }
    const codes = [person.s1, person.s2].filter(Boolean);
    // 연별은 해당 연도 전체, 색상 비교는 앞쪽 N개월(년별은 전년도)까지 함께 읽는다.
    let loadFrom = st.mode === "year" ? `${Number(st.from.slice(0, 4)) - 1}-01` : shiftMonth(months[0], -(st.color ? st.months : 0));
    let loadTo = st.mode === "year" ? `${st.to.slice(0, 4)}-12` : months[months.length - 1];
    if (loadTo > ctx.today.slice(0, 7)) loadTo = ctx.today.slice(0, 7);
    el("gwOut").innerHTML = '<p class="help" style="padding:12px">불러오는 중...</p>';
    let data;
    try {
      data = await ctx.load(codes, datesOf(monthRange(loadFrom, loadTo)));
    } catch (error) {
      if (no === drawNo && live()) {
        el("gwOut").innerHTML = "";
        el("gwError").textContent = `기록을 불러오지 못했습니다: ${error?.message || error}`;
      }
      return;
    }
    if (no !== drawNo || !live()) return;
    const series = buildSeries(data.daily, data.final);
    const labels = [["s1", "서브1"], ["s2", "서브2"]].filter(([k]) => person[k]);
    if (st.mode === "month") el("gwOut").innerHTML = monthTable(series, months, person, labels);
    else if (st.mode === "year") el("gwOut").innerHTML = yearTable(series, person, labels);
    else el("gwOut").innerHTML = graph(series, months, person, labels);
  };

  const cellClass = (sig) => (sig?.direction === "up" ? " rc-sig-up" : sig?.direction === "down" ? " rc-sig-down" : "");

  const monthTable = (series, months, person, labels) => {
    const opts = { mode: "growth", months: st.months, percent: st.percent, minimum: st.minimum };
    const head1 = months.map((m) => `<th colspan="${labels.length + 1}" class="rc-group">${safe(m.replace("-", "년 "))}월</th>`).join("");
    const head2 = months.map(() => `<th>날짜</th>${labels.map(([k, l]) => `<th class="num">${l}<small class="rc-d">${safe(person[k])}</small></th>`).join("")}`).join("");
    const body = SLOTS.map((slot) => {
      const isClose = Boolean(slot.close);
      const cells = months.map((m) => {
        const last = lastDay(m);
        const day = isClose ? closingDays(m)[slot.close - 1] : slot.day;
        if (!isClose && day > last) return `<td></td>${labels.map(() => "<td></td>").join("")}`;
        const date = `${m}-${pad(day)}`;
        const label = isClose ? `${slot.close}차 마감` : `${day}`;
        return `<td class="rc-dayno">${label}</td>${labels.map(([k]) => {
          const code = person[k];
          const value = isClose ? series.close(date, code) : series.daily(date, code);
          if (value === null) return '<td class="num rc-na">—</td>';
          const sig = !isClose && st.color ? signalFor(series, date, code, opts) : null;
          return `<td class="num${cellClass(sig)}"${sig ? ` title="${safe(signalTitle(sig, "누적"))}"` : ""}>${number(value)}</td>`;
        }).join("")}`;
      }).join("");
      return `<tr class="${isClose ? "rc-final" : ""}">${cells}</tr>`;
    }).join("");
    const totals = months.map((m) => labels.map(([k]) => monthTotal(series, m, person[k])));
    const totalRow = `<tr class="rc-final"><td class="rc-dayno" colspan="1">월합계</td>${months.map((m, i) => `${i ? '<td class="rc-dayno">월합계</td>' : ""}${totals[i].map((v) => `<td class="num"><b>${number(v)}</b></td>`).join("")}`).join("")}</tr>`;
    const rateRow = `<tr><td class="rc-dayno">증감률</td>${months.map((m, i) => `${i ? '<td class="rc-dayno">증감률</td>' : ""}${totals[i].map((v, j) => `<td class="num">${i ? safe(rate(v, totals[i - 1][j])) : "—"}</td>`).join("")}`).join("")}</tr>`;
    return `<table class="rc-table rc-grid"><thead><tr>${head1}</tr><tr>${head2}</tr></thead><tbody>${body}${totalRow}${rateRow}</tbody></table>`;
  };

  const yearTable = (series, person, labels) => {
    const fromY = Number(st.from.slice(0, 4));
    const toY = Number(st.to.slice(0, 4));
    const years = [];
    for (let y = fromY; y <= toY && years.length < 5; y++) years.push(String(y));
    const head1 = years.map((y) => `<th colspan="${labels.length}" class="rc-group">${y}년</th>`).join("");
    const head2 = years.map(() => labels.map(([k, l]) => `<th class="num">${l}<small class="rc-d">${safe(person[k])}</small></th>`).join("")).join("");
    const rows = Array.from({ length: 12 }, (_, i) => {
      const cells = years.map((y) => labels.map(([k]) => {
        const m = `${y}-${pad(i + 1)}`;
        const v = monthTotal(series, m, person[k]);
        if (v === null) return '<td class="num rc-na">—</td>';
        const end = `${m}-${pad(lastDay(m))}`;
        const sig = st.color && series.daily(end, person[k]) !== null ? signalFor(series, end, person[k], { mode: "yearly", percent: st.percent, minimum: st.minimum }) : null;
        return `<td class="num${cellClass(sig)}"${sig ? ` title="${safe(signalTitle(sig, "말일 누적"))}"` : ""}>${number(v)}</td>`;
      }).join("")).join("");
      return `<tr><td class="rc-dayno">${i + 1}월</td>${cells}</tr>`;
    }).join("");
    const totals = years.map((y) => labels.map(([k]) => yearTotal(series, y, person[k])));
    const prevTotals = years.map((y) => labels.map(([k]) => yearTotal(series, String(Number(y) - 1), person[k])));
    const total = `<tr class="rc-final"><td class="rc-dayno">연합계</td>${totals.map((t) => t.map((v) => `<td class="num"><b>${number(v)}</b></td>`).join("")).join("")}</tr>`;
    const rates = `<tr><td class="rc-dayno">전년 대비</td>${totals.map((t, i) => t.map((v, j) => `<td class="num">${safe(rate(v, prevTotals[i][j]))}</td>`).join("")).join("")}</tr>`;
    return `<table class="rc-table rc-grid"><thead><tr><th rowspan="2">월</th>${head1}</tr><tr>${head2}</tr></thead><tbody>${rows}${total}${rates}</tbody></table>`;
  };

  const graph = (series, months, person, labels) => {
    const valueAt = (m, code) => {
      if (st.basis === "total") return monthTotal(series, m, code);
      const k = Number(st.basis.slice(1)) - 1;
      return monthClosings(series, m, code)[k];
    };
    const lines = st.basis === "sum"
      ? [{ label: "서브1+서브2", color: "#d61f69", values: months.map((m) => {
          const vs = labels.map(([k]) => monthTotal(series, m, person[k]));
          return vs.every((v) => v !== null) ? vs.reduce((s, v) => s + v, 0) : null;
        }) }]
      : labels.map(([k, l], i) => ({ label: `${l} ${person[k]}`, color: i ? "#2563eb" : "#d61f69", values: months.map((m) => valueAt(m, person[k])) }));
    const all = lines.flatMap((l) => l.values).filter((v) => v !== null);
    const table = `<table class="rc-table rc-grid" style="margin-top:10px"><thead><tr><th>월</th>${lines.map((l) => `<th class="num">${safe(l.label)}</th>`).join("")}</tr></thead><tbody>${months.map((m, i) => `<tr><td class="rc-dayno">${safe(m)}</td>${lines.map((l) => `<td class="num">${number(l.values[i])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    if (!all.length) return `<p class="help" style="padding:12px">선택한 기간에 그래프로 그릴 값이 없습니다(월합계는 그달 네 번 최종마감이 모두 있어야 나옵니다).</p>${table}`;
    const W = Math.max(520, months.length * 70), H = 260, L = 70, R = 16, T = 16, B = 36;
    const max = Math.max(...all), min = Math.min(0, ...all);
    const x = (i) => L + (months.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (months.length - 1));
    const y = (v) => T + (H - T - B) * (1 - (v - min) / (max - min || 1));
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + (max - min) * f);
    const grid = ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="#e5e7eb"/><text x="${L - 6}" y="${y(t) + 4}" font-size="11" text-anchor="end" fill="#6b7280">${(t / 10000).toFixed(0)}만</text>`).join("");
    const xl = months.map((m, i) => `<text x="${x(i)}" y="${H - 12}" font-size="11" text-anchor="middle" fill="#6b7280">${safe(m.slice(2).replace("-", "."))}</text>`).join("");
    const paths = lines.map((l) => {
      let d = "";
      let pen = false;
      l.values.forEach((v, i) => {
        if (v === null) { pen = false; return; }
        d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
        pen = true;
      });
      const dots = l.values.map((v, i) => (v === null ? "" : `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" fill="${l.color}"><title>${safe(`${l.label} ${months[i]}: ${number(v)}`)}</title></circle>`)).join("");
      return `<path d="${d}" fill="none" stroke="${l.color}" stroke-width="2"/>${dots}`;
    }).join("");
    const legend = lines.map((l) => `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px"><i style="width:14px;height:3px;background:${l.color};display:inline-block"></i>${safe(l.label)}</span>`).join("");
    return `<div class="help" style="margin:6px 0">${legend}</div><div style="overflow:auto"><svg width="${W}" height="${H}" role="img" aria-label="성장 그래프">${grid}${xl}${paths}</svg></div>${table}`;
  };

  host.addEventListener("click", (e) => {
    const b = e.target.closest("[data-gw-mode]");
    if (!b) return;
    st.mode = b.dataset.gwMode;
    save();
    draw();
  });
  host.addEventListener("change", (e) => {
    const id = e.target.id;
    if (id === "gwPerson") st.person = e.target.value;
    else if (id === "gwFrom") st.from = e.target.value || st.from;
    else if (id === "gwTo") st.to = e.target.value || st.to;
    else if (id === "gwColor") st.color = e.target.checked;
    else if (id === "gwMonths") st.months = Number(e.target.value) === 6 ? 6 : 3;
    else if (id === "gwPercent") st.percent = Math.max(1, Number(e.target.value) || GROWTH_DEFAULTS.percent);
    else if (id === "gwMinimum") st.minimum = Math.max(0, Number(e.target.value) || 0);
    else if (id === "gwBasis") st.basis = e.target.value;
    else return;
    save();
    draw();
  });

  return { draw };
}
