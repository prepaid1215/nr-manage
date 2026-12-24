import { ranks, estimateSales, estimateRank, rdSalesNvLimit } from "./closing-allowance.js?v=20261212-8";
import { supabase } from "./supabase.js?v=20260829-34";
import { localDate } from "./date.js?v=20260829-25";
import { friendlyError } from "./errors.js?v=20260830-1";
import { isAppAdmin } from "./admin.js?v=20261213-11";
import { buildGrid, monthDates, nextDate, closingRound } from "./records-logic.js?v=20261216-1";
const now = new Date(),
  yearNow = now.getFullYear(),
  monthNow = now.getMonth() + 1,
  fmt = (value) => Number(value || 0).toLocaleString("ko-KR");
const rankFields = ["rank_close","rank_close_sub1","rank_close_sub2"];
const codeNames = ["본코드","서브1","서브2"];
const htmlEscape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);

async function roundSources(me, year, month) {
  const base = Number(me.member_no);
  if (!base) return () => ({});
  const codes = codeNames.map((_, i) => String(base+i));
  const dates = monthDates(`${year}-${String(month).padStart(2,"0")}`);
  const [checked, final] = await Promise.all([
    supabase.from("nrc_closing_reviews").select("member_no,closing_date,rank_name,certified_rank,checked_at,sub_ranks").eq("owner_id",me.id)
      .in("member_no",codes).gte("closing_date",dates[0]).lte("closing_date",dates.at(-1)).order("checked_at",{ascending:false}),
    supabase.from("nrc_daily_metrics").select("metric_date,user_id,rank_name,min_pv,ord_pv,snapshot_collected_at").eq("owner_id",me.id)
      .eq("record_kind","final").in("user_id",codes).gte("metric_date",dates[0]).lte("metric_date",dates.at(-1)).order("snapshot_collected_at",{ascending:false}),
  ]);
  if (checked.error || final.error) throw checked.error || final.error;
  const verified = checked.data.flatMap(row => [
    row, ...(row.sub_ranks || []).map(sub => ({
      member_no: sub.memberNo, closing_date: row.closing_date, checked_at: row.checked_at,
      rank_name: sub.rank, certified_rank: sub.certified,
    })),
  ]);
  return (round, i) => ({
    review: verified.find(r => r.member_no===codes[i] && closingRound(r.closing_date)===round),
    metric: final.data.find(r => r.user_id===codes[i] && closingRound(r.metric_date)===round),
  });
}
export async function closingPage(root, me) {
  // 칸은 서브코드(회원번호+1, +2)로 구분하고, "대실적/소실적" 이름은 두 값을 비교해 큰 쪽·작은 쪽에 붙인다(값에 따라 바뀜).
  const baseNo = Number(String(me.member_no || "").replace(/[^0-9]/g, ""));
  // 이름 끝 표시 방식: ab = (A)/(B), code = (서브회원번호), both = (A/서브회원번호). 선택은 이 브라우저에 저장한다.
  let labelStyle = "both";
  try {
    const saved = localStorage.getItem("closingLabelStyle");
    if (["ab", "code", "both"].includes(saved)) labelStyle = saved;
  } catch {
    // 저장소를 못 써도 기본값으로 동작한다.
  }
  const codeOf = (slot) => {
      const letter = slot === 1 ? "A" : "B",
        code = baseNo ? String(baseNo + slot) : "";
      if (labelStyle === "ab" || !code) return `(${letter})`;
      return labelStyle === "code" ? `(${code})` : `(${letter}/${code})`;
    },
    sub1 = (prefix) => `${prefix} 서브1${codeOf(1)}`,
    sub2 = (prefix) => `${prefix} 서브2${codeOf(2)}`;
  root.innerHTML = `<div class="view-tabs closing-tabs"><button class="active" data-closing-view="daily" type="button">일일 마감</button><button data-closing-view="monthly" type="button">월 마감매출</button></div><div id="monthlyClosing" hidden><section class="card"><div class="section-head"><div><h2>마감매출</h2><p class="help">월별 1~4차 매출과 직급마감을 저장합니다.</p></div><div class="period-pick"><select id="closingLabelStyle" title="칸 이름에 붙는 표시 방식"><option value="both"${labelStyle === "both" ? " selected" : ""}>이름: A·B + 번호</option><option value="ab"${labelStyle === "ab" ? " selected" : ""}>이름: A·B</option><option value="code"${labelStyle === "code" ? " selected" : ""}>이름: 서브회원번호</option></select><input id="closingYear" type="number" value="${yearNow}"><select id="closingMonth">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${i + 1 === monthNow ? "selected" : ""}>${i + 1}월</option>`).join("")}</select></div></div></section><form id="closingForm"><section class="card finance-rounds">${[1, 2, 3, 4].map((round) => `<article><h2>${round}차</h2><label>${sub1("자동매출")}<input data-field="auto_sales_a" data-round="${round}" type="number" min="0" value="0"></label><label>${sub2("자동매출")}<input data-field="auto_sales_b" data-round="${round}" type="number" min="0" value="0"></label><label>${sub1("마감매출")}<input data-field="closing_sales_a" data-round="${round}" type="number" min="0" value="0"></label><label>${sub2("마감매출")}<input data-field="closing_sales_b" data-round="${round}" type="number" min="0" value="0"></label><label>요금카드매출<input data-field="card_sales" data-round="${round}" type="number" min="0" value="0"></label>${rankFields.map((field, index) => `<label>${codeNames[index]} 직급마감<select data-field="${field}" data-round="${round}"><option value="">-</option>${ranks.map(v => `<option>${v}</option>`).join("")}</select><small class="help" data-rank-code="${index}" data-rank-source="${round}"></small></label>`).join("")}</article>`).join("")}</section><p class="help" id="closingAutoNote"></p><section class="finance-total"><span>이 달 마감매출</span><b id="closingTotal">0원</b></section><button class="primary" type="submit">전체 저장</button><div id="closingError" class="error"></div></form><section class="card"><h2>연간 요약</h2><div id="closingAnnual" class="annual-table-wrap"></div></section><section class="card"><h2>월마감 양식 만들기</h2><p class="help">위에서 고른 연/월 기준으로, 이번 달 개통 고객을 통신사·개통방법·가입유형으로 집계합니다.</p><button class="primary" id="makeMonthlyClose" type="button">양식 만들기</button><div id="monthlyCloseError" class="error"></div><pre id="monthlyClosePreview" class="daily-close-preview">연/월을 고르고 양식 만들기를 눌러주세요.</pre><div class="daily-close-actions"><button class="secondary" id="copyMonthlyClose" type="button">📋 복사하기</button><button class="secondary" id="downloadMonthlyClose" type="button" hidden>💾 JSON 다운로드</button></div><div id="monthlyCloseStatus" class="connection-status" hidden></div></section></div><div id="dailyClosing">
<section class="card daily-panel">
 <div class="daily-top">
  <div class="daily-title"><h2>일일 마감</h2>
   <div class="daily-date"><button id="dailyPrev" type="button" aria-label="전날">‹</button><label class="sr-only" for="dailyCloseDate">마감 날짜</label><input id="dailyCloseDate" type="date" value="${localDate()}"><button id="dailyNext" type="button" aria-label="다음날">›</button></div>
  </div>
  <button class="primary daily-copy" id="copyDailyClose" type="button">마감 복사</button>
 </div>
 <div class="daily-summary" aria-live="polite">
  <div class="daily-stat"><div class="stat-label"><span>신규개통 양도</span><span class="daily-count" id="dailyNewCount">—</span></div><div class="stat-value"><span id="dailyNewAmount">0</span><small>원</small></div></div>
  <div class="daily-stat"><div class="stat-label"><span>재충전 양도</span><span class="daily-count" id="dailyRechargeCount">—</span></div><div class="stat-value"><span id="dailyRechargeAmount">0</span><small>원</small></div></div>
  <div class="daily-stat total"><div class="stat-label"><span>총 마감 금액</span><span class="daily-count" id="dailyNetworkSummary">K망 0 · L망 0</span></div><div class="stat-value"><span id="dailyTotalAmount">0</span><small>원</small></div></div>
 </div>
 <div class="daily-close-form"><label>현재요금잔액 (비워두면 전날 잔액에서 자동 차감)<input id="dailyBalance" type="number" min="0" placeholder="처음 한 번만 직접 입력하세요"></label><button class="primary" id="makeDailyClose" type="button">마감 내역 만들기</button></div>
 <p class="connection-status">K망/L망 개통 대수는 고객 관리의 개통일과 통신사를 기준으로, 신규개통·재충전 금액은 활동 기록을 기준으로 자동 집계됩니다.</p>
 <div id="dailyCloseError" class="error"></div>
</section>
<section class="card daily-preview-panel"><h2>마감 보고 미리보기</h2><pre id="dailyClosePreview" class="daily-close-preview">날짜를 선택하고 마감 내역 만들기를 눌러주세요.</pre><div class="daily-close-actions"><button class="secondary" id="calendarDailyClose" type="button">캘린더 파일 저장</button></div><details class="daily-records"><summary>최근 양도 기록 <span class="muted" id="dailyRecordCount">0건</span></summary><div class="tablewrap"><table><thead><tr><th>소비자명</th><th>구분</th><th>처리일</th><th>금액</th></tr></thead><tbody id="dailyRows"><tr><td colspan="4" class="muted">마감 날짜를 선택해 주세요.</td></tr></tbody></table></div></details><div id="dailyCloseStatus" class="connection-status" hidden></div></section>
</div>`;
  const $ = (id) => document.getElementById(id),
    inputs = [...root.querySelectorAll("[data-field]")],
    total = () => {
      $("closingTotal").textContent =
        `${fmt(inputs.filter((i) => ["closing_sales_a", "closing_sales_b"].includes(i.dataset.field)).reduce((s, i) => s + Number(i.value || 0), 0))}원`;
    };
  inputs.forEach((i) => (i.oninput = () => {
    total();
    refreshLabels();
  }));
  isAppAdmin().then((admin) => {
    $("downloadMonthlyClose").hidden = !admin;
  });
  let dailyCloseText = "";
  async function previousBalance(date) {
    const prev = new Date(`${date}T00:00:00`);
    prev.setDate(prev.getDate() - 1);
    const prevKey = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-${String(prev.getDate()).padStart(2, "0")}`;
    const { data, error } = await supabase
      .from("daily_activities")
      .select("balance")
      .eq("owner_id", me.id)
      .eq("activity_date", prevKey)
      .maybeSingle();
    return error || !data ? null : Number(data.balance || 0);
  }
  async function makeDailyClose() {
    const date = $("dailyCloseDate").value;
    $("dailyCloseError").textContent = "";
    if (!date) return;
    ["dailyNewCount", "dailyRechargeCount", "dailyNewAmount", "dailyRechargeAmount", "dailyTotalAmount", "dailyNetworkSummary", "dailyRecordCount"].forEach((id) => {
      $(id).textContent = "불러오는 중";
    });
    const [customers, activity, transfers] = await Promise.all([
      supabase
        .from("customers")
        .select("network")
        .eq("owner_id", me.id)
        .eq("activation_date", date),
      supabase
        .from("daily_activities")
        .select("new_transfer,repurchase,balance")
        .eq("owner_id", me.id)
        .eq("activity_date", date)
        .maybeSingle(),
      supabase
        .from("transfer_records")
        .select("customer_name,field,activity_date,amount,created_at")
        .eq("owner_id", me.id)
        .eq("activity_date", date)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);
    if (customers.error || activity.error) {
      $("dailyCloseError").textContent = (
        customers.error || activity.error
      ).message;
      return;
    }
    const rows = customers.data || [],
      kCount = rows.filter((row) =>
        /^(KT|K망)/i.test(row.network || ""),
      ).length,
      lCount = rows.filter((row) =>
        /^(LG|L망)/i.test(row.network || ""),
      ).length,
      newTransfer = Number(activity.data?.new_transfer || 0),
      repurchase = Number(activity.data?.repurchase || 0),
      [, month, day] = date.split("-").map(Number);
    let balance;
    if ($("dailyBalance").value) {
      balance = Number($("dailyBalance").value);
    } else if (activity.data?.balance) {
      balance = Number(activity.data.balance);
      $("dailyBalance").value = balance;
    } else {
      const prior = await previousBalance(date);
      balance = prior == null ? 0 : prior - newTransfer - repurchase;
      if (prior != null) $("dailyBalance").value = balance;
    }
    const { error: saveError } = await supabase.from("daily_activities").upsert(
      { owner_id: me.id, activity_date: date, balance, updated_at: new Date().toISOString() },
      { onConflict: "owner_id,activity_date" },
    );
    if (saveError) {
      $("dailyCloseError").textContent = saveError.message;
      return;
    }
    const transferRows = transfers.error ? [] : transfers.data || [];
    const newRows = transferRows.filter((row) => row.field === "new_transfer");
    const rechargeRows = transferRows.filter((row) => row.field === "repurchase");
    $("dailyNewCount").textContent = transfers.error ? "상세 기록 없음" : `${newRows.length}건 · 개통 ${rows.length}회선`;
    $("dailyRechargeCount").textContent = transfers.error ? "상세 기록 없음" : `${rechargeRows.length}건`;
    $("dailyNewAmount").textContent = fmt(newTransfer);
    $("dailyRechargeAmount").textContent = fmt(repurchase);
    $("dailyTotalAmount").textContent = fmt(newTransfer + repurchase);
    $("dailyNetworkSummary").textContent = `K망 ${kCount} · L망 ${lCount}`;
    $("dailyRecordCount").textContent = transfers.error ? "건별 기록 미사용" : `${transferRows.length}건`;
    $("dailyRows").innerHTML = transfers.error
      ? '<tr><td colspan="4" class="muted">건별 양도 기록을 불러올 수 없습니다. 집계 금액은 기존 일일 기록 기준입니다.</td></tr>'
      : transferRows.length
        ? transferRows.map((row) => `<tr><td><strong>${htmlEscape(row.customer_name || "이름 없음")}</strong></td><td>${row.field === "new_transfer" ? "신규개통양도" : "재충전양도"}</td><td>${htmlEscape(row.activity_date || date)}</td><td>${fmt(row.amount)}원</td></tr>`).join("")
        : '<tr><td colspan="4" class="muted">이 날짜에 저장된 건별 양도 기록이 없습니다.</td></tr>';
    dailyCloseText = `${me.name || "담당자"}\n신규개통\n${month}월 ${day}일\n신규개통\nK망  ${kCount}대\nL망  ${lCount}대\n신규개통  ${fmt(newTransfer)}원\n재충전  ${fmt(repurchase)}원\n총  ${fmt(newTransfer + repurchase)}원\n현재요금잔액  ${fmt(balance)}원`;
    $("dailyClosePreview").textContent = dailyCloseText;
    $("dailyCloseStatus").hidden = true;
  }
  // 각 차수·종류(자동매출/마감매출)마다 서브1·서브2 값을 비교해 큰 쪽에 "대실적", 작은 쪽에 "소실적"을 붙인다.
  // 값이 하나라도 비어 있으면 어느 쪽이 큰지 알 수 없으므로 "서브1/서브2"로 둔다.
  function refreshLabels() {
    for (const round of [1, 2, 3, 4]) {
      for (const [kind, prefix] of [["auto_sales", "자동매출"], ["closing_sales", "마감매출"]]) {
        const a = inputs.find((i) => Number(i.dataset.round) === round && i.dataset.field === `${kind}_a`),
          b = inputs.find((i) => Number(i.dataset.round) === round && i.dataset.field === `${kind}_b`);
        if (!a || !b) continue;
        const known = a.value !== "" && b.value !== "",
          aBig = Number(a.value) >= Number(b.value),
          nameA = known ? (aBig ? "대실적" : "소실적") : "서브1",
          nameB = known ? (aBig ? "소실적" : "대실적") : "서브2";
        a.parentElement.firstChild.textContent = `${prefix} ${nameA}${codeOf(1)}`;
        b.parentElement.firstChild.textContent = `${prefix} ${nameB}${codeOf(2)}`;
      }
    }
  }
  // 기록 탭의 내 서브1·서브2 값으로 빈 칸을 채운다(이미 값이 있는 칸은 그대로 둔다).
  // 자동매출 = 마감일 당일 저녁 기록(마감 전), 마감매출 = 마감일 아래 "최종마감" 기록(마감 후).
  // 첫째 칸 = 서브1, 둘째 칸 = 서브2, 값은 기록 탭 기본값인 총실적(본인+대+소). 기록이 없는 칸은 비워 둔다.
  async function autoFillFromRecords(year, month, requestId) {
    const note = $("closingAutoNote");
    note.textContent = "";
    const memberNo = Number(String(me.member_no || "").replace(/[^0-9]/g, ""));
    if (!memberNo) return;
    try {
      const monthText = `${year}-${String(month).padStart(2, "0")}`,
        dates = monthDates(monthText),
        last = dates[dates.length - 1],
        codes = [String(memberNo + 1), String(memberNo + 2)],
        cols = "metric_date,user_id,ord_pv,max_pv,min_pv",
        probe = await supabase.from("nrc_daily_metrics").select("record_kind").limit(1),
        hasKind = !probe.error;
      let daily = supabase.from("nrc_daily_metrics").select(cols).eq("owner_id", me.id).in("user_id", codes).gte("metric_date", dates[0]).lte("metric_date", nextDate(last));
      if (hasKind) daily = daily.eq("record_kind", "daily");
      const dailyRes = await daily;
      if (dailyRes.error) throw dailyRes.error;
      let finalRows = null;
      if (hasKind) {
        const finalRes = await supabase.from("nrc_daily_metrics").select(cols).eq("owner_id", me.id).eq("record_kind", "final").in("user_id", codes).gte("metric_date", dates[0]).lte("metric_date", last);
        if (finalRes.error) throw finalRes.error;
        finalRows = finalRes.data || [];
      }
      if (requestId !== loadId || !note.isConnected) return;
      const grid = buildGrid(dailyRes.data || [], [{ code: String(memberNo), name: "", s1: codes[0], s2: codes[1] }], dates, "total", finalRows);
      let filled = 0;
      const put = (round, field, value) => {
        const input = inputs.find((i) => Number(i.dataset.round) === round && i.dataset.field === field);
        if (!input || value == null || input.value !== "") return;
        input.value = String(value);
        input.classList.add("auto-filled");
        filled += 1;
      };
      for (const round of [1, 2, 3, 4]) {
        const before = grid.find((row) => row.round === round && !row.final),
          after = grid.find((row) => row.round === round && row.final);
        if (before) {
          put(round, "auto_sales_a", before.cells[0]);
          put(round, "auto_sales_b", before.cells[1]);
        }
        if (after) {
          put(round, "closing_sales_a", after.cells[0]);
          put(round, "closing_sales_b", after.cells[1]);
        }
      }
      if (filled) note.textContent = `기록 탭의 내 서브1·서브2 값으로 빈 칸 ${filled}개를 채웠습니다(노란 칸). 자동매출은 마감일 당일 저녁 기록, 마감매출은 최종마감 기록입니다. 확인 후 "전체 저장"을 눌러야 저장됩니다.`;
    } catch {
      // 기록을 못 읽어도 직접 입력은 그대로 된다.
    }
  }
  let loadId = 0;
  async function load() {
    const requestId = ++loadId;
    const year = Number($("closingYear").value), month = Number($("closingMonth").value);
    const save = root.querySelector('#closingForm button[type="submit"]');
    save.disabled = true;
    const [{data, error}, reviews] = await Promise.all([
      supabase.from("closing_sales").select("*").eq("owner_id", me.id).eq("year", year),
      roundSources(me,year,month).then(source => ({source}), error => ({error})),
    ]);
    if (requestId !== loadId || !save.isConnected) return;
    if (error) {
      $("closingError").textContent = friendlyError(error);
      return;
    }
    inputs.forEach((input) => {
      const row = (data || []).find(
        (r) => r.month === month && r.round === Number(input.dataset.round),
      );
      input.value = row?.[input.dataset.field] || "";
      input.classList.remove("auto-filled");
    });
    for (const label of root.querySelectorAll("[data-rank-source]")) {
      const round = Number(label.dataset.rankSource);
      const index = Number(label.dataset.rankCode);
      const {review, metric} = reviews.source?.(round,index) || {};
      const rank = review?.rank_name || metric?.rank_name;
      label.textContent = review ? `본사 전회차 현재직급 · ${review.rank_name}` : metric?.rank_name ? `새벽 수집 당시 · ${metric.rank_name}` : "";
      const field = inputs.find(i => i.dataset.field === rankFields[index] && Number(i.dataset.round) === round);
      if (rank && !field.value) {
        if (![...field.options].some(o => o.value === rank)) field.add(new Option(rank, rank));
        field.value = rank;
        field.classList.add("auto-filled");
      }
    }
    $("closingError").textContent = reviews.error ? "본사 전회차 직급을 불러오지 못했습니다." : "";
    await autoFillFromRecords(year, month, requestId);
    if (requestId !== loadId || !save.isConnected) return;
    save.disabled = false;
    refreshLabels();
    total();
    $("closingAnnual").innerHTML = annualTable(data || [], ["closing_sales_a", "closing_sales_b"]);
  }
  $("closingYear").onchange = $("closingMonth").onchange = load;
  $("closingLabelStyle").onchange = () => {
    labelStyle = $("closingLabelStyle").value;
    try {
      localStorage.setItem("closingLabelStyle", labelStyle);
    } catch {
      // 저장하지 못해도 이번 화면에서는 바로 적용된다.
    }
    refreshLabels();
  };
  $("closingForm").onsubmit = async (e) => {
    e.preventDefault();
    const year = Number($("closingYear").value),
      month = Number($("closingMonth").value),
      values = [1, 2, 3, 4].map((round) => ({
        owner_id: me.id,
        year,
        month,
        round,
        ...Object.fromEntries(
          inputs
            .filter((i) => Number(i.dataset.round) === round)
            .map((i) => [
              i.dataset.field,
              rankFields.includes(i.dataset.field) ? i.value : Number(i.value || 0),
            ]),
        ),
        updated_at: new Date().toISOString(),
      })),
      { error } = await supabase
        .from("closing_sales")
        .upsert(values, { onConflict: "owner_id,year,month,round" });
    if (error) $("closingError").textContent = friendlyError(error);
    else load();
  };
  let monthlyCloseText = "",
    monthlyCloseData = null;
  async function makeMonthlyClose() {
    $("monthlyCloseError").textContent = "";
    const year = Number($("closingYear").value),
      month = Number($("closingMonth").value),
      start = `${year}-${String(month).padStart(2, "0")}-01`,
      end = `${year}-${String(month).padStart(2, "0")}-31`,
      { data, error } = await supabase
        .from("customers")
        .select("network,activation_method,subscription_type")
        .eq("owner_id", me.id)
        .gte("activation_date", start)
        .lte("activation_date", end);
    if (error) {
      $("monthlyCloseError").textContent = friendlyError(error);
      return;
    }
    const rows = data || [],
      bucket = (network) => {
        const scoped = rows.filter((r) =>
          network === "K" ? /^(KT|K망)/i.test(r.network || "") : /^(LG|L망)/i.test(r.network || ""),
        );
        const postpaid = scoped.filter((r) => r.subscription_type === "후불").length,
          rest = scoped.filter((r) => r.subscription_type !== "후불"),
          agentSmart = rest.filter((r) => r.activation_method === "앤스마트").length,
          platform = rest.filter((r) => r.activation_method === "플랫폼").length;
        return { agentSmart, platform, postpaid, total: agentSmart + platform + postpaid };
      },
      k = bucket("K"),
      l = bucket("L"),
      offline = rows.filter((r) => r.activation_method === "지점방문" && r.subscription_type !== "후불").length,
      total = k.total + l.total + offline;
    monthlyCloseText = `${me.name || "담당자"}\nK망 앤스마트 + 플랫폼 + 후불 : ${k.agentSmart}+${k.platform}+${k.postpaid}=${k.total}\nL망 앤스마트 + 플랫폼 + 후불 : ${l.agentSmart}+${l.platform}+${l.postpaid}=${l.total}\n타센터 및 오프라인 : ${offline}\n총합계 : ${total}`;
    monthlyCloseData = {
      manager: me.name || "담당자",
      year,
      month,
      k_network: { agent_smart: k.agentSmart, platform: k.platform, postpaid: k.postpaid, total: k.total },
      l_network: { agent_smart: l.agentSmart, platform: l.platform, postpaid: l.postpaid, total: l.total },
      offline,
      total,
      generated_at: new Date().toISOString(),
    };
    $("monthlyClosePreview").textContent = monthlyCloseText;
    $("monthlyCloseStatus").hidden = true;
  }
  $("makeMonthlyClose").onclick = makeMonthlyClose;
  $("copyMonthlyClose").onclick = async () => {
    if (!monthlyCloseText) await makeMonthlyClose();
    try {
      await navigator.clipboard.writeText(monthlyCloseText);
      $("monthlyCloseStatus").hidden = false;
      $("monthlyCloseStatus").textContent = "월마감 양식을 복사했습니다.";
    } catch {
      $("monthlyCloseError").textContent =
        "복사 권한이 없습니다. 미리보기 내용을 직접 선택해 주세요.";
    }
  };
  $("downloadMonthlyClose").onclick = async () => {
    if (!(await isAppAdmin())) return;
    if (!monthlyCloseData) await makeMonthlyClose();
    if (!monthlyCloseData) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(monthlyCloseData, null, 2)], {
        type: "application/json;charset=utf-8",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `월마감-${monthlyCloseData.year}-${String(monthlyCloseData.month).padStart(2, "0")}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };
  root.querySelectorAll("[data-closing-view]").forEach(
    (button) =>
      (button.onclick = () => {
        const daily = button.dataset.closingView === "daily";
        root
          .querySelectorAll("[data-closing-view]")
          .forEach((item) => item.classList.toggle("active", item === button));
        $("monthlyClosing").hidden = daily;
        $("dailyClosing").hidden = !daily;
        if (daily) makeDailyClose();
      }),
  );
  $("makeDailyClose").onclick = makeDailyClose;
  const shiftCloseDate = (offset) => {
    const date = new Date(`${$("dailyCloseDate").value}T00:00:00`);
    if (Number.isNaN(date.getTime())) return;
    date.setDate(date.getDate() + offset);
    $("dailyCloseDate").value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    $("dailyCloseDate").dispatchEvent(new Event("change", { bubbles: true }));
  };
  $("dailyPrev").onclick = () => shiftCloseDate(-1);
  $("dailyNext").onclick = () => shiftCloseDate(1);
  $("dailyCloseDate").onchange = () => {
    $("dailyBalance").value = "";
    dailyCloseText = "";
    makeDailyClose();
  };
  makeDailyClose();
  $("dailyBalance").oninput = () => dailyCloseText && makeDailyClose();
  $("copyDailyClose").onclick = async () => {
    if (!dailyCloseText) await makeDailyClose();
    try {
      await navigator.clipboard.writeText(dailyCloseText);
      $("dailyCloseStatus").hidden = false;
      $("dailyCloseStatus").textContent = "마감 내역을 복사했습니다.";
    } catch {
      $("dailyCloseError").textContent =
        "복사 권한이 없습니다. 미리보기 내용을 직접 선택해 주세요.";
    }
  };
  $("calendarDailyClose").onclick = async () => {
    if (!dailyCloseText) await makeDailyClose();
    const date = $("dailyCloseDate").value.replaceAll("-", "");
    if (!date || !dailyCloseText) return;
    const next = new Date(`${$("dailyCloseDate").value}T00:00:00`);
    next.setDate(next.getDate() + 1);
    const nextDate = `${next.getFullYear()}${String(next.getMonth() + 1).padStart(2, "0")}${String(next.getDate()).padStart(2, "0")}`;
    const escaped = dailyCloseText
      .replaceAll("\\", "\\\\")
      .replaceAll("\n", "\\n")
      .replaceAll(",", "\\,");
    const calendar = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//NRC//Daily Closing//KO\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${date}\r\nDTEND;VALUE=DATE:${nextDate}\r\nSUMMARY:일일 마감\r\nDESCRIPTION:${escaped}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([calendar], { type: "text/calendar;charset=utf-8" }),
    );
    link.download = `일일마감-${$("dailyCloseDate").value}.ics`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  await load();
}
export async function commissionPage(root, me) {
  const rounds = [1, 2, 3, 4];
  function codeDetail(name, index) {
    return `<details class="comm-code" data-commission-code="${index}">
      <summary><strong>${name}</strong><span data-summary-rank></span><b data-code-total></b></summary>
      <div class="comm-fields">
        <p class="help" data-code-source></p>
        <label>마감 현재직급<select name="rank"><option value="">미확인</option>${ranks.map(r=>`<option>${r}</option>`).join("")}</select></label>
        <label>직급 구분<select name="type"><option value="">선택</option><option value="new">신규 승급</option><option value="keep">유지</option></select></label>
        <label>인정 본인 NV<input name="own" type="number" min="0" aria-description="DT·GD 승급 매출 제외"></label>
        <label>매출장려금(원)<input name="sales" type="number" min="0" placeholder="확인 필요"><small data-amount-source="sales"></small></label>
        <label>직급장려금(원)<input name="rankBonus" type="number" min="0" placeholder="확인 필요"><small data-amount-source="rankBonus"></small></label>
      </div></details>`;
  }
  root.innerHTML = `<div id="commissionView">
    <section class="card comm-head">
      <h2>수당 관리</h2><div class="comm-period"><input id="commYear" aria-label="조회 연도" type="number" value="${yearNow}"><select id="commMonth" aria-label="조회 월">${Array.from({length:12},(_,i)=>`<option value="${i+1}" ${i+1===monthNow?"selected":""}>${i+1}월</option>`).join("")}</select></div>
      <div class="comm-month-total"><span>월 예상 수당</span><b id="commTotal">조회 중</b><small id="commCoverage"></small></div>
    </section>
    <form id="commForm"><fieldset disabled class="card comm-editor" aria-label="차수별 예상 수당">
      <div class="comm-round-nav" role="group" aria-label="조회 차수">${rounds.map(r=>`<button type="button" data-round-pick="${r}" aria-controls="commRound${r}" aria-pressed="${r===1}"><strong>${r}차</strong><span>조회 중</span></button>`).join("")}</div>
      ${rounds.map(r=>`<article id="commRound${r}" data-commission-card="${r}" ${r===1?"":"hidden"}>
        <div class="comm-round-head"><h2>${r}차 수당</h2><output></output></div>${codeNames.map(codeDetail).join("")}</article>`).join("")}
      </fieldset><div id="commError" class="error" role="status"></div><button class="primary" type="submit" disabled>이 달 저장</button>
    </form><section class="card comm-annual"><h2>연간 수당 요약 · 저장분</h2><div id="commAnnual" class="annual-table-wrap"></div></section></div>`;
  const amountKeys = ["sales","rankBonus"];
  const cards = [...root.querySelectorAll("[data-commission-card]")];
  const form = root.querySelector("#commForm"), save = form.querySelector("button[type=submit]");
  let generation = 0, sources, closingRows, savedRows, activeYear, activeMonth;
  const get = (node,key) => node.querySelector(`[name="${key}"]`);
  const value = (node,key) => get(node,key).value === "" ? null : Number(get(node,key).value);
  const parts = card => [...card.querySelectorAll("[data-commission-code]")];
  const savedFor = round => savedRows.find(r=>r.month===activeMonth && r.round===round);
  const picks = [...form.querySelectorAll("[data-round-pick]")];
  function showRound(round) {
    cards.forEach(card => { card.hidden = card.dataset.commissionCard !== round; });
    picks.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.roundPick === round)));
  }
  picks.forEach(button => { button.onclick = () => showRound(button.dataset.roundPick); });
  form.addEventListener("invalid", event => {
    const detail = event.target.closest("details");
    if (detail) {
      showRound(detail.closest("article").dataset.commissionCard);
      detail.open = true;
    }
  }, true);
  function calculate(node) {
    const round = Number(node.closest("article").dataset.commissionCard), i = Number(node.dataset.commissionCode);
    const {review, metric} = sources(round,i);
    const rank = get(node,"rank").value, own = value(node,"own");
    const nv = metric?.min_pv != null && own != null ? Number(metric.min_pv)+own : null;
    const type = get(node,"type");
    if (!type.dataset.manual) type.value = rank && ranks.indexOf(review?.certified_rank)>ranks.indexOf(rank) ? "keep" : "";
    const supported = activeYear*100+activeMonth >= 202610;
    const amounts = supported ? [estimateSales(rank, review?.certified_rank, nv), estimateRank(rank,get(node,"type").value)] : [null,null];
    const missingSales = nv == null ? "마감 실적과 인정 본인 NV 필요" : !rank ? "마감 직급 필요" : nv < 60000 && !review?.certified_rank ? "인증직급 확인 필요" : "해당 직급·실적의 지급 구간 확인 필요";
    const salesNote = rank === "RD" && nv > rdSalesNvLimit ? "예상 · RD 상한 400만 NV 적용" : "예상";
    const reason = [missingSales, rank ? "신규 승급·유지 구분 필요" : "마감 직급 필요"];
    amountKeys.forEach((key,index)=>{
      const input = get(node,key);
      if (!input.dataset.manual) input.value = amounts[index] ?? "";
      node.querySelector(`[data-amount-source="${key}"]`).textContent = input.dataset.manual
        ? "명세·직접 입력" : amounts[index] != null ? (key === "sales" ? salesNote : "예상") : supported ? reason[index] : "해당 월 명세 확인 필요";
    });
    node.querySelector("[data-summary-rank]").textContent = rank || "직급 미확인";
    const values = amountKeys.map(k => value(node,k));
    const total = values.reduce((sum,v) => sum + (v ?? 0),0);
    const hasSource = !!(metric || review || rank || own != null || values.some(v => v != null));
    node.dataset.hasSource = String(hasSource);
    node.querySelector("[data-code-total]").textContent = values.every(v=>v!=null) ? fmt(total)+"원"
      : total ? fmt(total)+"원 · 일부" : hasSource ? "확인 필요" : "자료 대기";
  }
  function summarize() {
    let monthly = 0, hasAmount = false, incomplete = false;
    cards.forEach((card,index)=>{
      const old = savedFor(Number(card.dataset.commissionCard));
      const nodes = parts(card);
      const values = nodes.flatMap(n=>amountKeys.map(k=>value(n,k)));
      const complete = values.every(v=>v!=null);
      const legacy = !complete && old && !old.code_allowances && Number(old.amount)>0;
      const total = legacy ? Number(old.amount) : values.reduce((a,b)=>a+(b??0),0);
      const started = legacy || nodes.some(n=>n.dataset.hasSource==="true");
      const known = complete || total>0;
      const amount = fmt(total)+"원";
      const label = legacy ? "기존 저장 합계 "+amount : complete ? "차수 합계 "+amount
        : total ? "확인분 소계 "+amount : started ? "금액 확인 필요" : "자료 대기";
      card.querySelector("output").textContent = label;
      picks[index].querySelector("span").textContent = known ? amount+(!legacy && !complete?" · 일부":"") : label;
      monthly += total;
      hasAmount ||= known;
      incomplete ||= started && !complete && !legacy;
    });
    root.querySelector("#commTotal").textContent = hasAmount ? fmt(monthly)+"원" : incomplete ? "확인 필요" : "자료 대기";
    root.querySelector("#commCoverage").textContent = incomplete ? "미확인 항목 있음" : "";
  }
  async function load() {
    const id=++generation;
    const year=Number(root.querySelector("#commYear").value), month=Number(root.querySelector("#commMonth").value);
    form.querySelector("fieldset").disabled=true;
    save.disabled=true;
    try {
      const [rows,closing,source] = await Promise.all([
        supabase.from("commissions").select("*").eq("owner_id",me.id).eq("year",year),
        supabase.from("closing_sales").select("round,rank_close,rank_close_sub1,rank_close_sub2").eq("owner_id",me.id).eq("year",year).eq("month",month),
        roundSources(me,year,month)
      ]);
      if (id!==generation || !form.isConnected) return;
      if (rows.error || closing.error) throw rows.error || closing.error;
      const changedPeriod = year!==activeYear || month!==activeMonth;
      activeYear=year; activeMonth=month; savedRows=rows.data; closingRows=closing.data; sources=source;
      for (const card of cards) {
        const round=Number(card.dataset.commissionCard), old=savedFor(round);
        for (const node of parts(card)) {
          const i=Number(node.dataset.commissionCode), data=old?.code_allowances?.[i] || {};
          const {review,metric}=sources(round,i);
          const savedRank=closingRows.find(r=>r.round===round)?.[rankFields[i]];
          const manualRank = data.rankManual ?? !!data.rank;
          const rank = (manualRank && data.rank) || review?.rank_name || savedRank || metric?.rank_name || data.rank || "";
          if (manualRank) get(node,"rank").dataset.manual="1"; else delete get(node,"rank").dataset.manual;
          get(node,"rank").value=rank;
          get(node,"own").value=data.own ?? metric?.ord_pv ?? "";
          get(node,"type").value=data.type || "";
          if (data.typeManual ?? !!data.type) get(node,"type").dataset.manual="1"; else delete get(node,"type").dataset.manual;
          const sourceText = manualRank ? "저장 직급" : review ? "본사 전회차 확인" : savedRank ? "월마감 직급" : metric ? "새벽 기록 · 전회차 미확인" : "";
          node.querySelector("[data-code-source]").textContent = [metric ? `소실적 ${fmt(metric.min_pv)} NV` : "마감 실적 자료 대기", sourceText, "인정 본인 NV에서 DT·GD 승급 매출 제외"].filter(Boolean).join(" · ");
          if (changedPeriod) node.open=false;
          amountKeys.forEach(key=>{
            const input=get(node,key);
            if (data[key]!=null && data[key+"Manual"]) input.dataset.manual="1"; else delete input.dataset.manual;
            input.value=data[key] ?? "";
          });
          calculate(node);
        }
      }
      if (changedPeriod) {
        const current = cards.filter(card=>parts(card).some(n=>n.dataset.hasSource==="true") || savedFor(Number(card.dataset.commissionCard))?.amount>0).at(-1);
        showRound(current?.dataset.commissionCard || "1");
      }
      summarize();
      root.querySelector("#commAnnual").innerHTML=annualTable(savedRows,"amount");
      root.querySelector("#commError").textContent="";
      form.querySelector("fieldset").disabled=false;
      save.disabled=false;
    } catch(error) {
      if (id===generation && form.isConnected) root.querySelector("#commError").textContent=friendlyError(error);
    }
  }
  form.oninput = e=>{
    const node=e.target.closest("[data-commission-code]");
    if (!node) return;
    if (["rank","type",...amountKeys].includes(e.target.name)) {
      if (e.target.value==="") delete e.target.dataset.manual; else e.target.dataset.manual="1";
    }
    calculate(node); summarize();
  };
  root.querySelector("#commYear").onchange=root.querySelector("#commMonth").onchange=load;
  form.onsubmit=async e=>{
    e.preventDefault();
    if (save.disabled) return;
    const rows=[];
    for (const card of cards) {
      const round=Number(card.dataset.commissionCard);
      const code_allowances=parts(card).map(node=>({
        rank:get(node,"rank").value, rankManual:!!get(node,"rank").dataset.manual, type:get(node,"type").value, typeManual:!!get(node,"type").dataset.manual, own:value(node,"own"),
        ...Object.fromEntries(amountKeys.flatMap(k=>[[k,value(node,k)],[k+"Manual",!!get(node,k).dataset.manual]]))
      }));
      const values=code_allowances.flatMap(c=>amountKeys.map(k=>c[k]));
      const old=savedFor(round);
      if (old && !old.code_allowances && old.amount>0 && values.some(v=>v==null)) continue;
      if (values.every(v=>v==null) && !old?.code_allowances && !code_allowances.some(c=>c.rankManual || c.typeManual)) continue;
      rows.push({owner_id:me.id,year:activeYear,month:activeMonth,round,code_allowances,amount:values.reduce((a,b)=>a+(b??0),0),updated_at:new Date().toISOString()});
    }
    if (!rows.length) return;
    save.disabled=true;
    const {error}=await supabase.from("commissions").upsert(rows,{onConflict:"owner_id,year,month,round"});
    if (error) {root.querySelector("#commError").textContent=friendlyError(error);save.disabled=false;}
    else await load();
  };
  await load();
}
function annualTable(rows, field) {
  const fields = Array.isArray(field) ? field : [field],
    value = (row) => fields.reduce((s, f) => s + Number(row?.[f] || 0), 0),
    months = Array.from({ length: 12 }, (_, i) => i + 1),
    rounds = [1, 2, 3, 4];
  return `<table class="annual-table"><thead><tr><th>차수</th>${months.map((m) => `<th>${m}월</th>`).join("")}<th>합</th></tr></thead><tbody>${rounds.map((round) => `<tr><th>${round}차</th>${months.map((month) => `<td>${fmt(value(rows.find((r) => r.month === month && r.round === round)))}</td>`).join("")}<td>${fmt(rows.filter((r) => r.round === round).reduce((s, r) => s + value(r), 0))}</td></tr>`).join("")}<tr><th>월합</th>${months.map((month) => `<td>${fmt(rows.filter((r) => r.month === month).reduce((s, r) => s + value(r), 0))}</td>`).join("")}<td>${fmt(rows.reduce((s, r) => s + value(r), 0))}</td></tr></tbody></table>`;
}
