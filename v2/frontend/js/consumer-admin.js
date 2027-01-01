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

export async function consumerAdminPage(root, me, openAccountSettings = () => {}) {
  root.innerHTML = `
    <section class="card">
      <div class="section-head">
        <div>
          <h2>소비자 관리</h2>
          <p class="help">관리자 전용 화면 · 로그인한 계정에 연결된 소비자 회선만 표시합니다.</p>
        </div>
        <button class="secondary compact" id="consumerAccountSettings" type="button">NRC 계정 추가·관리</button>
      </div>
      <div id="consumerLoadStatus" class="connection-status">소비자 회선 확인 중...</div>
      <div class="admin-summary" id="consumerSummary" hidden></div>
    </section>
    <section class="card">
      <div class="section-head">
        <div><h2>소비자 회선</h2><p class="help">전화번호는 일부 가려서 표시합니다. 낮은 잔액부터 정렬합니다.</p></div>
        <button class="secondary compact" id="consumerReload" type="button">새로고침</button>
      </div>
      <div class="consumer-admin-filters">
        <label>망<select id="consumerNetwork"><option value="all">전체</option><option value="KT">KT</option><option value="LG">LG</option></select></label>
        <label>확인 상태<select id="consumerFilter"><option value="all">전체</option><option value="attention">확인 필요</option><option value="low">잔액 부족</option><option value="status">상태 확인</option></select></label>
        <label>검색<input id="consumerSearch" type="search" placeholder="이름, 구분, 요금제"></label>
      </div>
      <div class="admin-table-wrap">
        <table class="admin-table consumer-admin-table">
          <thead><tr><th>망</th><th>구분</th><th>전화번호</th><th>소비자 이름</th><th>등록일</th><th>잔액</th><th>요금제</th><th>상태</th><th>마지막 수집</th></tr></thead>
          <tbody id="consumerRows"><tr><td colspan="9" class="help">불러오는 중...</td></tr></tbody>
        </table>
      </div>
    </section>
    <section class="card">
      <h2>최근 변경 이력</h2>
      <p class="help">잔액 또는 회선 상태가 이전 수집값과 달라진 경우만 기록합니다.</p>
      <div class="admin-table-wrap">
        <table class="admin-table consumer-history-table">
          <thead><tr><th>변경 시각</th><th>망</th><th>전화번호</th><th>항목</th><th>이전</th><th>현재</th></tr></thead>
          <tbody id="consumerHistory"><tr><td colspan="6" class="help">불러오는 중...</td></tr></tbody>
        </table>
      </div>
    </section>`;

  root.querySelector("#consumerAccountSettings").onclick = openAccountSettings;
  const status = root.querySelector("#consumerLoadStatus");
  let lines = [];

  const renderLines = () => {
    const network = root.querySelector("#consumerNetwork").value;
    const filter = root.querySelector("#consumerFilter").value;
    const query = root.querySelector("#consumerSearch").value.trim().toLocaleLowerCase("ko-KR");
    const shown = lines.filter((line) => {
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
      return `<tr><td>${escapeHtml(line.network)}</td><td>${escapeHtml(line.category)}</td><td>${escapeHtml(maskPhone(line.phone_number))}</td><td>${escapeHtml(line.consumer_name || "-")}</td><td>${escapeHtml(line.registered_on || "-")}</td><td class="num">${balance}</td><td>${plan}</td><td>${state}</td><td>${dateTime(line.last_collected_at)}</td></tr>`;
    }).join("") : `<tr><td colspan="9" class="help">${lines.length ? "조건에 맞는 회선이 없습니다." : "아직 수집된 소비자 회선이 없습니다."}</td></tr>`;
  };

  const load = async () => {
    if (!me?.id) {
      status.textContent = "로그인 계정 정보를 확인하지 못했습니다.";
      return;
    }
    status.textContent = "소비자 회선 확인 중...";
    root.querySelector("#consumerRows").innerHTML = '<tr><td colspan="9" class="help">불러오는 중...</td></tr>';
    root.querySelector("#consumerHistory").innerHTML = '<tr><td colspan="6" class="help">불러오는 중...</td></tr>';
    const [lineResult, historyResult] = await Promise.all([
      supabase.from("nrc_consumer_lines")
        .select("source_account_id,network,category,phone_number,consumer_name,registered_on,balance_amount,balance_text,plan_name,plan_monthly_fee,line_status,content,last_collected_at")
        .eq("owner_id", me.id).order("balance_amount", { ascending: true, nullsFirst: false }).range(0, 4999),
      supabase.from("nrc_consumer_line_history")
        .select("network,phone_number,change_type,previous_value,current_value,changed_at")
        .eq("owner_id", me.id).order("changed_at", { ascending: false }).limit(100),
    ]);
    if (lineResult.error) {
      status.textContent = "소비자 회선을 읽지 못했습니다. DB RUN_064 적용 상태와 권한을 확인해 주세요.";
      root.querySelector("#consumerRows").innerHTML = `<tr><td colspan="9" class="help">${escapeHtml(lineResult.error.message)}</td></tr>`;
      root.querySelector("#consumerHistory").innerHTML = '<tr><td colspan="6" class="help">이력을 불러오지 못했습니다.</td></tr>';
      return;
    }
    if (historyResult.error) {
      status.textContent = "회선 목록은 읽었지만 변경 이력을 읽지 못했습니다.";
      root.querySelector("#consumerHistory").innerHTML = `<tr><td colspan="6" class="help">${escapeHtml(historyResult.error.message)}</td></tr>`;
    } else {
      const history = historyResult.data || [];
      root.querySelector("#consumerHistory").innerHTML = history.length ? history.map((item) => `<tr><td>${dateTime(item.changed_at)}</td><td>${escapeHtml(item.network)}</td><td>${escapeHtml(maskPhone(item.phone_number))}</td><td>${item.change_type === "balance" ? "잔액" : "회선 상태"}</td><td>${escapeHtml(item.previous_value || "-")}</td><td>${escapeHtml(item.current_value || "-")}</td></tr>`).join("") : '<tr><td colspan="6" class="help">변경 이력이 없습니다.</td></tr>';
    }
    lines = lineResult.data || [];
    const lowCount = lines.filter(isLowBalance).length;
    const abnormalCount = lines.filter(isAbnormal).length;
    root.querySelector("#consumerSummary").hidden = false;
    root.querySelector("#consumerSummary").innerHTML = `<article><span>전체 회선</span><b>${lines.length.toLocaleString("ko-KR")}</b></article><article><span>잔액 부족</span><b>${lowCount.toLocaleString("ko-KR")}</b></article><article><span>상태 확인</span><b>${abnormalCount.toLocaleString("ko-KR")}</b></article>`;
    status.textContent = `내 계정 회선 ${lines.length.toLocaleString("ko-KR")}건 · KT ${lines.filter((line) => line.network === "KT").length}건 / LG ${lines.filter((line) => line.network === "LG").length}건`;
    renderLines();
  };

  ["#consumerNetwork", "#consumerFilter"].forEach((selector) => root.querySelector(selector).addEventListener("change", renderLines));
  root.querySelector("#consumerSearch").addEventListener("input", renderLines);
  root.querySelector("#consumerReload").onclick = load;
  await load();
}
