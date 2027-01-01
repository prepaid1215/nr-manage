import { supabase } from "./supabase.js?v=20260829-34";

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));
const won = (value) => value == null || value === "" ? "요금 미확인" : `${Number(value).toLocaleString("ko-KR")}원`;
const normalStatuses = new Set(["사용", "정상", "사용중", "사용 중"]);
const isLowBalance = (line) => line.balance_amount != null && line.plan_monthly_fee != null && Number(line.balance_amount) < Number(line.plan_monthly_fee);
const isAbnormal = (line) => {
  const lineStatus = String(line.line_status || "").trim();
  const contentStatus = String(line.content || "").trim();
  return !normalStatuses.has(lineStatus) || (contentStatus && !normalStatuses.has(contentStatus));
};
const maskPhone = (value) => {
  const text = String(value || "");
  const digits = text.replace(/\D/g, "");
  if (digits.length < 7) return text ? "번호 일부 가림" : "-";
  return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
};
const dateTime = (value) => {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? escapeHtml(value) : escapeHtml(date.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }));
};
const moneySort = (a, b) => Number(a.balance_amount ?? Number.MAX_SAFE_INTEGER) - Number(b.balance_amount ?? Number.MAX_SAFE_INTEGER);

const errors = {
  LOGIN_FAILED: "NRC 로그인 실패",
  READ_FAILED: "원본 회선 표를 읽지 못함",
  ACCOUNT_REMOVED: "수집 계정 삭제됨",
  CREDENTIALS_UNAVAILABLE: "저장한 로그인 정보를 읽지 못함",
  SAVE_FAILED: "회선 DB 저장 실패",
};
const pending = job => ["QUEUED", "RUNNING"].includes(job?.status);

async function readLines(owner) {
  const rows = [];
  const size = 500;
  for (let start = 0; ; start += size) {
    const { data, error } = await supabase.from("nrc_consumer_lines")
      .select("source_account_id,network,category,phone_number,consumer_name,registered_on,balance_amount,balance_text,plan_name,plan_monthly_fee,line_status,content,last_collected_at")
      .eq("owner_id", owner).order("source_account_id").order("phone_number").order("category")
      .range(start, start + size - 1);
    if (error) return { error };
    rows.push(...data);
    if (data.length < size) return { data: rows };
  }
}

export async function consumerAdminPage(root, me, { openAccountSettings, request, preferredDevice }) {
  root.innerHTML = `
    <section class="card">
      <div class="section-head">
        <div>
          <h2>소비자 관리</h2>
          <p class="help">관리자 전용 화면 · 로그인한 계정에 연결된 소비자 회선만 표시합니다.</p>
        </div>
        <button class="secondary compact" id="consumerAccountSettings" type="button">NRC 계정 추가·관리</button>
      </div>
      <div class="connection-actions"><button class="primary compact" id="consumerRun" type="button" disabled>등록한 계정 모두 수집</button></div>
      <p id="consumerBatchStatus" class="help" aria-live="polite"></p>
      <div id="consumerSellers" class="schedule-list"></div>
      <div id="consumerLoadStatus" class="connection-status">소비자 회선 확인 중...</div>
      <div class="admin-summary" id="consumerSummary" hidden></div>
    </section>
    <section class="card">
      <div class="section-head">
        <div><h2>소비자 회선</h2><p class="help">전화번호는 일부 가려서 표시합니다. 낮은 잔액부터 정렬합니다.</p></div>
        <button class="secondary compact" id="consumerReload" type="button">새로고침</button>
      </div>
      <div class="consumer-admin-filters">
        <label>매출자<select id="consumerSeller"><option value="">전체</option></select></label>
        <label>망<select id="consumerNetwork"><option value="all">전체</option><option value="KT">KT</option><option value="LG">LG</option></select></label>
        <label>확인 상태<select id="consumerFilter"><option value="all">전체</option><option value="attention">확인 필요</option><option value="low">잔액 부족</option><option value="status">상태 확인</option></select></label>
        <label>검색<input id="consumerSearch" type="search" placeholder="이름, 구분, 요금제"></label>
      </div>
      <div class="admin-table-wrap">
        <table class="admin-table consumer-admin-table">
          <thead><tr><th>매출자</th><th>망</th><th>구분</th><th>전화번호</th><th>소비자 이름</th><th>등록일</th><th>잔액</th><th>요금제</th><th>상태</th><th>마지막 수집</th></tr></thead>
          <tbody id="consumerRows"><tr><td colspan="10" class="help">불러오는 중...</td></tr></tbody>
        </table>
      </div>
    </section>
    <section class="card">
      <h2>최근 변경 이력</h2>
      <p class="help">잔액 또는 회선 상태가 이전 수집값과 달라진 경우만 기록합니다.</p>
      <div class="admin-table-wrap">
        <table class="admin-table consumer-history-table">
          <thead><tr><th>변경 시각</th><th>매출자</th><th>망</th><th>전화번호</th><th>항목</th><th>이전</th><th>현재</th></tr></thead>
          <tbody id="consumerHistory"><tr><td colspan="7" class="help">불러오는 중...</td></tr></tbody>
        </table>
      </div>
    </section>`;

  root.querySelector("#consumerAccountSettings").onclick = openAccountSettings;
  const status = root.querySelector("#consumerLoadStatus");
  const sellerFilter = root.querySelector("#consumerSeller");
  const button = root.querySelector("#consumerRun");
  const batchStatus = root.querySelector("#consumerBatchStatus");
  const sellerList = root.querySelector("#consumerSellers");
  let lines = [];
  let history = [];
  let historyError = false;
  let accounts = [];
  let job = null;
  let names = new Map();
  let requestId = null;
  let pollTimer;
  let latestJobError = "";

  function sellerName(source) {
    return names.get(source) || "기존 수집 계정";
  }

  function renderSellers() {
    const selected = sellerFilter.value;
    names = new Map(accounts.map(account => [account.source_account_id, account.seller_name]));
    for (const line of [...lines, ...history]) {
      if (!names.has(line.source_account_id)) names.set(line.source_account_id, `기존 수집 계정 ${names.size + 1}`);
    }
    sellerFilter.replaceChildren(new Option("전체", ""));
    names.forEach((name, source) => sellerFilter.add(new Option(name, source)));
    sellerFilter.value = names.has(selected) ? selected : "";
    sellerList.innerHTML = accounts.map(account => {
      const result = job?.results?.[account.id];
      const details = result?.error ? errors[result.error] || "수집 실패" : "";
      const summary = account.last_collected_at
        ? `KT ${account.last_kt}건 · LG ${account.last_lg}건 · ${dateTime(account.last_collected_at)}`
        : "아직 수집하지 않음";
      return `<article class="schedule-item"><div><b>${escapeHtml(account.seller_name)}</b><small>${summary}</small>
        ${details ? `<small class="error">${escapeHtml(details)}</small>` : ""}</div></article>`;
    }).join("");
    const labels = { QUEUED: "등록된 수집 PC를 기다리는 중", RUNNING: "매출자 계정별로 수집 중",
      SUCCESS: "모든 매출자 계정 수집 완료", PARTIAL: "일부 매출자 계정 수집 실패", ERROR: "수집 실패 또는 대기 시간 초과" };
    batchStatus.textContent = latestJobError || labels[job?.status] || "";
    button.disabled = !accounts.length || pending(job);
  }

  function renderHistory() {
    const target = root.querySelector("#consumerHistory");
    const shown = history.filter(item => !sellerFilter.value || item.source_account_id === sellerFilter.value);
    target.innerHTML = shown.length ? shown.map(item => `<tr><td>${dateTime(item.changed_at)}</td><td>${escapeHtml(sellerName(item.source_account_id))}</td><td>${escapeHtml(item.network)}</td><td>${escapeHtml(maskPhone(item.phone_number))}</td><td>${item.change_type === "balance" ? "잔액" : "회선 상태"}</td><td>${escapeHtml(item.previous_value || "-")}</td><td>${escapeHtml(item.current_value || "-")}</td></tr>`).join("")
      : `<tr><td colspan="7" class="help">${historyError ? "이력을 불러오지 못했습니다." : "변경 이력이 없습니다."}</td></tr>`;
  }

  const renderLines = () => {
    const network = root.querySelector("#consumerNetwork").value;
    const filter = root.querySelector("#consumerFilter").value;
    const query = root.querySelector("#consumerSearch").value.trim().toLocaleLowerCase("ko-KR");
    const scope = lines.filter(line => !sellerFilter.value || line.source_account_id === sellerFilter.value);
    const lowCount = scope.filter(isLowBalance).length;
    const abnormalCount = scope.filter(isAbnormal).length;
    const summary = root.querySelector("#consumerSummary");
    summary.hidden = false;
    summary.innerHTML = `<article><span>전체 회선</span><b>${scope.length}</b></article><article><span>잔액 부족</span><b>${lowCount}</b></article><article><span>상태 확인</span><b>${abnormalCount}</b></article>`;
    status.textContent = `회선 ${scope.length}건 · KT ${scope.filter(line => line.network === "KT").length}건 / LG ${scope.filter(line => line.network === "LG").length}건`;
    const shown = scope.filter((line) => {
      if (network !== "all" && line.network !== network) return false;
      const low = isLowBalance(line), abnormal = isAbnormal(line);
      if (filter === "attention" && !low && !abnormal) return false;
      if (filter === "low" && !low) return false;
      if (filter === "status" && !abnormal) return false;
      if (query && ![line.consumer_name, line.category, line.plan_name, line.line_status, line.content].some((value) => String(value || "").toLocaleLowerCase("ko-KR").includes(query))) return false;
      return true;
    }).sort((a, b) => Number(isLowBalance(b) || isAbnormal(b)) - Number(isLowBalance(a) || isAbnormal(a)) || moneySort(a, b));

    root.querySelector("#consumerRows").innerHTML = shown.length ? shown.map((line) => {
      const low = isLowBalance(line), abnormal = isAbnormal(line);
      const statusText = [line.line_status, line.content].filter(Boolean).join(" · ") || "-";
      const state = abnormal ? `<b class="error">${escapeHtml(statusText)}</b>` : escapeHtml(statusText);
      const balance = `${escapeHtml(line.balance_text || won(line.balance_amount))}${low ? ' <b class="error">잔액 부족</b>' : ""}`;
      const plan = `${escapeHtml(line.plan_name || "-")}<small>${won(line.plan_monthly_fee)}</small>`;
      return `<tr><td>${escapeHtml(sellerName(line.source_account_id))}</td><td>${escapeHtml(line.network)}</td><td>${escapeHtml(line.category)}</td><td>${escapeHtml(maskPhone(line.phone_number))}</td><td>${escapeHtml(line.consumer_name || "-")}</td><td>${escapeHtml(line.registered_on || "-")}</td><td class="num">${balance}</td><td>${plan}</td><td>${state}</td><td>${dateTime(line.last_collected_at)}</td></tr>`;
    }).join("") : `<tr><td colspan="10" class="help">${lines.length ? "조건에 맞는 회선이 없습니다." : "아직 수집된 소비자 회선이 없습니다."}</td></tr>`;
  };

  async function load() {
    if (!me?.id) {
      status.textContent = "로그인 계정 정보를 확인하지 못했습니다.";
      return;
    }
    status.textContent = "소비자 회선 확인 중...";
    const [lineResult, historyResult, metadata] = await Promise.all([
      readLines(me.id),
      supabase.from("nrc_consumer_line_history")
        .select("source_account_id,network,phone_number,change_type,previous_value,current_value,changed_at")
        .eq("owner_id", me.id).order("changed_at", { ascending: false }).limit(100),
      request("/consumer/accounts").catch(error => {
        latestJobError = error.message;
        return null;
      }),
    ]);
    if (!button.isConnected) return;
    if (metadata) accounts = metadata.accounts;
    if (lineResult.error) {
      status.textContent = "소비자 회선 DB를 읽지 못했습니다.";
      return;
    }
    const watermarks = new Map(accounts.filter(a => a.last_collected_at)
      .map(a => [a.source_account_id, new Date(a.last_collected_at).getTime()]));
    lines = lineResult.data.filter(line => !watermarks.has(line.source_account_id)
      || Date.parse(line.last_collected_at) >= watermarks.get(line.source_account_id));
    historyError = Boolean(historyResult.error);
    history = historyResult.data || [];
    renderSellers();
    renderLines();
    renderHistory();
  }

  async function checkJob(id) {
    clearTimeout(pollTimer);
    try {
      const response = await request(id ? `/consumer/batches?id=${encodeURIComponent(id)}` : "/consumer/batches");
      if (!button.isConnected) return;
      const refresh = response.job && !pending(response.job) &&
        (pending(job) || job?.id !== response.job.id);
      job = response.job;
      latestJobError = "";
      if (refresh) await load();
      renderSellers();
    } catch (error) {
      latestJobError = error.message;
      renderSellers();
    }
    if (button.isConnected && pending(job)) pollTimer = setTimeout(() => checkJob(job.id), 3500);
  }

  button.onclick = async () => {
    button.disabled = true;
    batchStatus.textContent = "소비자 수집 요청 중...";
    try {
      requestId ??= crypto.randomUUID();
      const queued = await request("/consumer/batches", { method: "POST", body: JSON.stringify({
        requestId, preferredDevice: await preferredDevice(),
      }) });
      requestId = null;
      job = { id: queued.id, status: "QUEUED" };
      await checkJob(queued.id);
    } catch (error) {
      latestJobError = error.message;
      renderSellers();
    }
  };
  sellerFilter.onchange = () => { renderLines(); renderHistory(); };
  ["#consumerNetwork", "#consumerFilter"].forEach(selector => root.querySelector(selector).addEventListener("change", renderLines));
  root.querySelector("#consumerSearch").addEventListener("input", renderLines);
  root.querySelector("#consumerReload").onclick = async () => { await load(); await checkJob(); };
  await load();
  await checkJob();
}
