import { maskNo } from "./member-no.js?v=20261213-11";
import { supabase } from "./supabase.js?v=20260829-34";
import { friendlyError } from "./errors.js?v=20260830-1";
import { branchBreakdown, buildPerformanceModel } from "./performance-calculator.js?v=20260831-61";
import { boxTreeHtml } from "./box-tree.js?v=20261213-11";
import { weekAt, nextDate, FINAL_RULE_START, kstDate } from "./records-logic.js?v=20261216-1";
import { installAdminPasswordReset } from "./account-recovery.js?v=20261108-1";

const safe = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
const date = (value) => value ? new Date(value).toLocaleString("ko-KR") : "기록 없음";
const pageNames = {
  home: "홈", customers: "고객", activity: "활동", checklist: "체크",
  organization: "조직", performance: "실적", commission: "수당",
  closing: "마감", team: "팀", settings: "설정", admin: "오류확인",
};
const eventNames = { page_view: "화면 방문", action: "버튼 사용", submit: "저장/실행", error: "오류" };

export async function isAppAdmin() {
  const { data, error } = await supabase.rpc("is_app_admin");
  if (error) return false;
  return Boolean(data);
}

export async function adminPage(root) {
  root.innerHTML = `<section class="card"><div class="section-head"><div><h2>오류확인 사용현황</h2><p class="help">가입자별 접속·수집·마감 사용 현황입니다. 비밀번호와 입력 내용은 기록하지 않습니다.</p></div><button id="adminReload" class="secondary compact" type="button">새로고침</button></div><div id="adminSummary" class="admin-summary"></div><label>사용자 검색<input id="adminSearch" type="search" placeholder="이름, 앱 아이디, 회원번호"></label><div id="adminError" class="error"></div></section><section class="card"><h2>가입자 현황</h2><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>사용자</th><th>최근 활동</th><th>최근 화면</th><th>수집 (성공/실패)</th><th>마감 계획</th></tr></thead><tbody id="adminUsers"></tbody></table></div></section><section class="card"><div class="section-head"><div><h2>최근 수집 작업</h2><p class="help">수집 한 건마다 누가 요청했고 어느 PC가 처리했는지 보여줍니다. PC 소유자가 요청자와 다르면 함께 표시합니다.</p><p id="adminJobsFilter" class="help" hidden></p></div><label style="display:flex;align-items:center;gap:6px;white-space:nowrap"><input id="adminJobsFailedOnly" type="checkbox" style="width:auto"> 실패만</label></div><div id="adminJobsError" class="error"></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>요청 시각</th><th>요청자</th><th>처리 PC</th><th>결과</th></tr></thead><tbody id="adminJobs"></tbody></table></div></section><section class="card"><h2>최근 행동</h2><div id="adminEvents" class="admin-events"></div></section><dialog id="adminGenealogyDialog" class="member-dialog admin-genealogy-dialog"><div class="dialog-head"><h2 id="adminGenealogyTitle">사용자 계보도</h2><button class="secondary compact" id="adminGenealogyDownload" type="button" hidden>💾 JSON 다운로드</button><button id="adminGenealogyClose" type="button">×</button></div><div class="admin-genealogy-body"><p id="adminGenealogyMeta" class="help"></p><div class="nrc-week-nav" id="adminWeekNav" hidden><button type="button" id="adminWeekPrev" aria-label="이전 주차">◀</button><b id="adminWeekTitle"></b><button type="button" id="adminWeekNext" aria-label="다음 주차">▶</button><span class="rc-badge" id="adminWeekBadge">최신</span><span class="nrc-week-phase" id="adminWeekPhase" hidden><button type="button" data-phase="before" class="active">마감 전</button><button type="button" data-phase="after">마감 후</button></span></div><div id="adminPlanSummary" class="admin-plan-summary"></div><div id="adminGenealogyError" class="error"></div><div class="tree-focus-bar admin-tree-tools"><span>기준: <b id="adminTreeFocus">-</b></span><div><button class="secondary compact" id="adminTreeHome" type="button">맨 위로</button><button class="secondary compact" id="adminTreeUp" type="button">상위로</button><span class="tree-zoom-controls"><button class="secondary compact" id="adminZoomOut" type="button">−</button><button class="secondary compact" id="adminZoomReset" type="button">100%</button><button class="secondary compact" id="adminZoomIn" type="button">＋</button></span></div></div><p class="help">회원을 클릭하면 그 사람을 맨 위로 놓고 다시 그립니다. 빈 공간을 끌면 계보도가 이동하고, Shift + 마우스 휠(맥 트랙패드는 핀치)로 확대·축소합니다.</p><div id="adminGenealogyTree" class="box-tree pannable-tree"><div class="tree-stage" id="adminGenealogyStage"><p class="help">계보도를 불러오는 중...</p></div></div></div></dialog>`;
  const $ = (id) => document.getElementById(id);
  const openPasswordReset = installAdminPasswordReset(root);
  let users = [], genealogyModel = null, genealogyHomeId = null,
    genealogyFocusId = null, genealogyZoom = 1, genealogyPayload = null, genealogyPayloadName = "";
  // ---- 이전 주차 계보도: 최신 계보 구조에 그 주차 기록(마감 전 = 마감일 저녁, 마감 후 = 최종마감)의 값을 입힌다 ----
  let genealogyBase = null; // { userId, payload, model, meta }
  const adminWeek = { offset: 0, phase: "before", token: 0 },
    adminMetricsCache = new Map(),
    ADMIN_WEEK_BACK_LIMIT = -48, // 12개월
    mdText = (value) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`,
    weekSource = (week, phase) => {
      // 규칙 시행(FINAL_RULE_START) 이후 마감일은 최종마감 기록, 그 전 마감일은 다음 날 일반 기록을 마감 후로 쓴다.
      if (phase === "before") return { date: week.to, kind: "daily" };
      return week.to >= FINAL_RULE_START ? { date: week.to, kind: "final" } : { date: nextDate(week.to), kind: "daily" };
    },
    pastPayload = (payload, records) => {
      const byId = new Map(records.map((record) => [String(record.user_id), record]));
      const overlay = (row) => {
        const record = byId.get(String(row?.userId ?? "")),
          base = { ...row, completedClosingNv: 0, closingDescendantDeltaNv: 0 };
        if (!record) return { ...base, ordPv: 0, maxPv: 0, minPv: 0, lineMetricsFound: false };
        const hasReal = record.real_lines != null,
          hasTotal = record.consumer_total_lines != null;
        return {
          ...base,
          ordPv: Number(record.ord_pv || 0),
          maxPv: Number(record.max_pv || 0),
          minPv: Number(record.min_pv || 0),
          rankName: record.rank_name || row.rankName,
          lineMetricsFound: hasReal || hasTotal,
          lineMetricsVersion: 2,
          lineMetricsAvailable: { realLines: hasReal, consumerTotalLines: hasTotal },
          realLines: hasReal ? Number(record.real_lines) : null,
          consumerTotalLines: hasTotal ? Number(record.consumer_total_lines) : null,
        };
      };
      return { ...payload, rstLst: (payload.rstLst || []).map(overlay), members: (payload.members || []).map(overlay) };
    },
    renderAdminWeek = async () => {
      if (!genealogyBase) return;
      const week = weekAt(kstDate(new Date()), adminWeek.offset),
        past = adminWeek.offset < 0,
        token = ++adminWeek.token;
      $("adminWeekNav").hidden = false;
      $("adminWeekTitle").textContent = `${week.round}주차 ${mdText(week.from)} ~ ${mdText(week.to)}`;
      $("adminWeekPrev").disabled = adminWeek.offset <= ADMIN_WEEK_BACK_LIMIT;
      $("adminWeekNext").disabled = adminWeek.offset >= 0;
      $("adminWeekBadge").textContent = past ? "완료" : "최신";
      $("adminWeekBadge").classList.toggle("rc-badge-wait", !past);
      $("adminWeekPhase").hidden = !past;
      $("adminWeekPhase").querySelectorAll("[data-phase]").forEach((button) => button.classList.toggle("active", button.dataset.phase === adminWeek.phase));
      $("adminGenealogyError").textContent = "";
      if (!past) {
        genealogyModel = genealogyBase.model;
        $("adminGenealogyMeta").textContent = genealogyBase.meta;
        renderAdminTree();
        return;
      }
      const source = weekSource(week, adminWeek.phase),
        label = `${week.round}주차 ${adminWeek.phase === "after" ? "마감 후" : "마감 전"}`,
        caption = adminWeek.phase === "after" && source.kind === "final" ? `${mdText(nextDate(week.to))} 새벽 최종마감 기록` : adminWeek.phase === "after" ? `${mdText(source.date)} 기록` : `${mdText(week.to)} 저녁 기록`,
        key = `${genealogyBase.userId}|${source.date}|${source.kind}`;
      $("adminGenealogyMeta").textContent = `${label} 기록을 불러오는 중...`;
      let records = adminMetricsCache.get(key);
      if (!records) {
        const { data, error } = await supabase.rpc("admin_user_metrics", { p_user_id: genealogyBase.userId, p_metric_date: source.date, p_record_kind: source.kind });
        if (token !== adminWeek.token) return; // 읽는 사이 다른 주차로 옮겼으면 그대로 둔다
        if (error) {
          genealogyModel = null;
          $("adminGenealogyMeta").textContent = `${label} 기록을 불러오지 못했습니다.`;
          $("adminGenealogyStage").innerHTML = "";
          $("adminGenealogyError").textContent = friendlyError(error, "이전 주차 기록을 불러오지 못했습니다. RUN_059를 먼저 실행해 주세요.");
          return;
        }
        records = data || [];
        adminMetricsCache.set(key, records);
      }
      if (token !== adminWeek.token) return;
      if (!records.length) {
        genealogyModel = null;
        $("adminGenealogyMeta").textContent = `${label} · ${caption}`;
        $("adminGenealogyStage").innerHTML = `<p class="help">${label} 기록이 없습니다.</p>`;
        return;
      }
      try {
        const model = buildPerformanceModel(pastPayload(genealogyBase.payload, records));
        genealogyModel = model;
        if (!model.byId.has(String(genealogyFocusId))) genealogyFocusId = genealogyHomeId;
        const missing = model.rows.length - records.filter((record) => model.byId.has(String(record.user_id))).length;
        $("adminGenealogyMeta").textContent = `${label} · ${caption} · 기록 ${records.length.toLocaleString()}명${missing > 0 ? ` · 기록 없는 회원 ${missing.toLocaleString()}명은 0으로 표시` : ""} · 계보 구조는 최신 기준`;
        renderAdminTree();
      } catch (parseError) {
        $("adminGenealogyError").textContent = friendlyError(parseError, "이전 주차 계보를 만들지 못했습니다.");
      }
    };
  const centerAdminTree = () => {
    const canvas = $("adminGenealogyTree");
    requestAnimationFrame(() => {
      canvas.scrollLeft = Math.max(0, (canvas.scrollWidth - canvas.clientWidth) / 2);
      canvas.scrollTop = 0;
    });
  };
  const renderAdminTree = () => {
    if (!genealogyModel || !genealogyFocusId) return;
    const focus = genealogyModel.byId.get(genealogyFocusId);
    $("adminTreeFocus").textContent = focus?.userName || genealogyFocusId;
    $("adminTreeUp").disabled = !focus?.ppId || !genealogyModel.byId.has(String(focus.ppId));
    $("adminGenealogyStage").style.zoom = genealogyZoom;
    $("adminGenealogyStage").innerHTML = boxTreeHtml(genealogyModel, genealogyFocusId, {
      depth: 10, hideDate: true, clickable: true,
      totalOf: (row) => branchBreakdown(row).total,
    });
    centerAdminTree();
  };
  const setAdminZoom = (value) => {
    genealogyZoom = Math.min(1.8, Math.max(0.4, Number(value.toFixed(2))));
    $("adminGenealogyStage").style.zoom = genealogyZoom;
    $("adminZoomReset").textContent = `${Math.round(genealogyZoom * 100)}%`;
    centerAdminTree();
  };
  const renderUsers = () => {
    const query = $("adminSearch").value.trim().toLowerCase();
    const filtered = users.filter((row) =>
      [row.name, row.username, row.member_no].some((value) => String(value || "").toLowerCase().includes(query)),
    );
    $("adminUsers").innerHTML = filtered.length
      ? filtered.map((row) => `<tr><td><b>${safe(row.name || "이름 없음")}</b><small>${safe(row.username || "-")} · ${safe(maskNo(row.member_no || "회원번호 없음"))}</small>${row.status === "ACTIVE" ? `<button class="secondary compact admin-reset-button" data-admin-reset="${safe(row.user_id)}" type="button">비밀번호 초기화</button>` : ""}</td><td>${safe(date(row.last_seen_at))}<small>기록 ${Number(row.event_count || 0).toLocaleString()}건</small></td><td>${safe(pageNames[row.last_page] || row.last_page || "-")}</td><td>${safe(date(row.last_snapshot_at))}<small>총 ${Number(row.collection_count || 0).toLocaleString()}회 · 성공 ${Number(row.job_success_count || 0).toLocaleString()} · ${Number(row.job_error_count || 0) ? `<button class="admin-fail-link" data-admin-fail="${safe(row.user_id)}" type="button" title="이 사용자의 실패 작업 보기">실패 ${Number(row.job_error_count).toLocaleString()} ›</button>` : "실패 0"}</small><button class="secondary compact admin-tree-button" data-admin-records="${safe(row.user_id)}" type="button">기록 확인</button>${row.last_snapshot_at ? `<button class="secondary compact admin-tree-button" data-admin-user="${safe(row.user_id)}" type="button">계보도 보기</button>` : ""}</td><td>진행 ${Number(row.draft_plan_count || 0)} · 완료 ${Number(row.done_plan_count || 0)}</td></tr>`).join("")
      : '<tr><td colspan="5">일치하는 사용자가 없습니다.</td></tr>';
  };
  const load = async () => {
    $("adminError").textContent = "";
    const [usersResult, eventsResult] = await Promise.all([
      supabase.rpc("admin_user_overview"),
      supabase.rpc("admin_recent_events", { p_limit: 200 }),
    ]);
    const error = usersResult.error || eventsResult.error;
    if (error) {
      $("adminError").textContent = friendlyError(error, "관리자 현황을 불러오지 못했습니다. RUN_021을 먼저 실행해 주세요.");
      return;
    }
    users = usersResult.data || [];
    const events = eventsResult.data || [];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const activeToday = users.filter((row) => row.last_seen_at && new Date(row.last_seen_at) >= today).length;
    const errorsToday = events.filter((row) => row.event_type === "error" && new Date(row.created_at) >= today).length;
    const totalCollections = users.reduce((sum, row) => sum + Number(row.collection_count || 0), 0);
    const totalCollectionErrors = users.reduce((sum, row) => sum + Number(row.job_error_count || 0), 0);
    $("adminSummary").innerHTML = `<article><span>전체 가입자</span><b>${users.length}명</b></article><article><span>오늘 활동</span><b>${activeToday}명</b></article><article><span>최근 오류</span><b>${errorsToday}건</b></article><article><span>전체 수집</span><b>${totalCollections.toLocaleString()}회</b></article><article><span>수집 실패</span><b>${totalCollectionErrors.toLocaleString()}건</b></article>`;
    renderUsers();
    $("adminEvents").innerHTML = events.length
      ? events.map((row) => {
          const isError = row.event_type === "error";
          const detailMessage = [row.detail?.name, row.detail?.message].filter(Boolean).join(": ");
          return `<article${isError ? ' class="admin-event-error"' : ""}><time>${safe(date(row.created_at))}</time><b>${safe(row.user_name || row.username || "사용자")}</b><span>${safe(eventNames[row.event_type] || row.event_type)} · ${safe(pageNames[row.page] || row.page || "-")}${row.action ? ` · ${safe(row.action)}` : ""}</span>${isError && detailMessage ? `<small class="error">${safe(detailMessage)}</small>` : ""}</article>`;
        }).join("")
      : '<p class="help">아직 기록된 행동이 없습니다.</p>';
  };
  const jobStatusNames = { SUCCESS: "성공", ERROR: "실패", RUNNING: "수집 중", CLAIMED: "배정됨", CANCELLED: "취소" };
  let jobsUserId = "";
  const loadJobs = async () => {
    $("adminJobsError").textContent = "";
    const filterBox = $("adminJobsFilter");
    const filterUser = jobsUserId ? users.find((row) => row.user_id === jobsUserId) : null;
    filterBox.hidden = !jobsUserId;
    if (jobsUserId) {
      filterBox.innerHTML = `<b>${safe(filterUser?.name || "선택한 사용자")}</b> 님의 작업만 보는 중 · <button class="admin-fail-link" id="adminJobsFilterClear" type="button">전체 보기</button>`;
      $("adminJobsFilterClear").onclick = () => { jobsUserId = ""; loadJobs(); };
    }
    const { data: rawData, error } = await supabase.rpc("admin_recent_sync_jobs", {
      p_limit: jobsUserId ? 300 : 100, p_only_failed: $("adminJobsFailedOnly").checked,
    });
    const data = jobsUserId && rawData ? rawData.filter((row) => row.requester_id === jobsUserId) : rawData;
    if (error) {
      $("adminJobs").innerHTML = "";
      $("adminJobsError").textContent = friendlyError(error, "수집 작업을 불러오지 못했습니다. RUN_057을 먼저 실행해 주세요.");
      return;
    }
    $("adminJobs").innerHTML = (data || []).length
      ? data.map((row) => {
          const requester = row.requester_name || row.requester_username || "알 수 없음";
          const device = row.device_name
            ? `<b>${safe(row.device_name)}</b>${row.device_revoked ? "<small>해제된 PC</small>" : ""}${row.device_owner_name && row.device_owner_name !== row.requester_name ? `<small>PC 소유자 ${safe(row.device_owner_name)}</small>` : ""}`
            : `<small>${row.status === "ERROR" ? "PC 배정 전 실패" : "배정 전"}</small>`;
          const detail = row.status === "ERROR" ? (row.error || row.message) : row.message;
          const failed = row.status === "ERROR";
          return `<tr${failed ? ' class="admin-event-error"' : ""}><td>${safe(date(row.requested_at))}<small>${row.completed_at ? `완료 ${safe(date(row.completed_at))}` : ""}</small></td><td><b>${safe(requester)}</b><small>${safe(row.requester_username || "")}${row.source_account_id ? ` · NRC ${safe(row.source_account_id)}` : ""}</small></td><td>${device}</td><td><b>${safe(jobStatusNames[row.status] || row.status)}</b>${detail ? `<small${failed ? ' class="error"' : ""}>${safe(detail)}</small>` : ""}</td></tr>`;
        }).join("")
      : '<tr><td colspan="4">표시할 수집 작업이 없습니다.</td></tr>';
  };
  $("adminJobsFailedOnly").onchange = loadJobs;
  $("adminSearch").oninput = renderUsers;
  $("adminReload").onclick = () => { load(); loadJobs(); };
  $("adminGenealogyClose").onclick = () => $("adminGenealogyDialog").close();
  $("adminGenealogyDownload").onclick = () => {
    if (!genealogyPayload) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(genealogyPayload, null, 2)], { type: "application/json;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${genealogyPayloadName || "collected-data"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };
  $("adminUsers").onclick = async (event) => {
    const recordsButton = event.target.closest("[data-admin-records]");
    if (recordsButton) {
      const user = users.find((row) => row.user_id === recordsButton.dataset.adminRecords);
      recordsButton.disabled = true;
      const { data, error } = await supabase.rpc("admin_user_record_status", { p_user_id: recordsButton.dataset.adminRecords });
      recordsButton.disabled = false;
      let dialog = $("adminRecordDialog");
      if (!dialog) {
        dialog = document.createElement("dialog");
        dialog.id = "adminRecordDialog";
        dialog.className = "member-dialog";
        document.body.append(dialog);
      }
      const body = error
        ? `<p class="error">${safe(friendlyError(error, "기록 상태를 불러오지 못했습니다. RUN_064를 먼저 실행해 주세요."))}</p>`
        : (data || []).length
          ? `<table class="admin-table"><thead><tr><th>NRC 계정</th><th>최근 기록일</th><th>등록 인원</th><th>그 날 기록</th></tr></thead><tbody>${data.map((row) => {
              const missing = row.missing_names || [];
              const ok = row.tracked_count > 0 && !missing.length;
              return `<tr><td><b>${safe(row.acct)}</b></td><td>${safe(row.latest_date || "-")}<small>${row.last_collected_at ? `수집 ${safe(date(row.last_collected_at))}` : ""}</small></td><td>${Number(row.tracked_count)}명</td><td><b style="color:${ok ? "#1a7f4b" : missing.length ? "#b42318" : "inherit"}">${Number(row.recorded_count)}/${Number(row.tracked_count)}명</b>${missing.length ? `<small class="error">기록 없음: ${safe(missing.join(", "))}</small>` : ok ? "<small>등록한 사람 모두 기록됨</small>" : ""}</td></tr>`;
            }).join("")}</tbody></table><p class="help">등록한 날의 기록은 없고, 등록 뒤 첫 수집이 끝난 다음 날부터 쌓입니다. 진행 중인 오늘 날짜는 비어 보일 수 있습니다.</p>`
          : '<p class="help">이 사용자는 아직 기록 데이터가 없습니다.</p>';
      dialog.innerHTML = `<div class="dialog-head"><h2>${safe(user?.name || "사용자")} 기록 확인</h2><button class="secondary compact" type="button" id="adminRecordClose">닫기</button></div>${body}`;
      $("adminRecordClose").onclick = () => dialog.close();
      dialog.showModal();
      return;
    }
    const failButton = event.target.closest("[data-admin-fail]");
    if (failButton) {
      jobsUserId = failButton.dataset.adminFail;
      $("adminJobsFailedOnly").checked = true;
      await loadJobs();
      $("adminJobs").closest(".card").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const resetButton = event.target.closest("[data-admin-reset]");
    if (resetButton) {
      const user = users.find((row) => row.user_id === resetButton.dataset.adminReset);
      if (user) openPasswordReset(user);
      return;
    }
    const button = event.target.closest("[data-admin-user]");
    if (!button) return;
    const user = users.find((row) => row.user_id === button.dataset.adminUser);
    $("adminGenealogyTitle").textContent = `${user?.name || "사용자"} 계보도`;
    $("adminGenealogyMeta").textContent = "최신 수집 데이터와 마감 계획을 불러오는 중...";
    $("adminPlanSummary").innerHTML = "";
    $("adminGenealogyError").textContent = "";
    $("adminGenealogyStage").innerHTML = '<p class="help">계보도를 불러오는 중...</p>';
    $("adminGenealogyDownload").hidden = true;
    genealogyPayload = null;
    genealogyBase = null;
    adminWeek.token += 1;
    $("adminWeekNav").hidden = true;
    $("adminGenealogyDialog").showModal();
    const [snapshotResult, plansResult] = await Promise.all([
      supabase.rpc("admin_user_latest_snapshot", { p_user_id: button.dataset.adminUser }),
      supabase.rpc("admin_user_closing_plans", { p_user_id: button.dataset.adminUser }),
    ]);
    const error = snapshotResult.error || plansResult.error;
    if (error) {
      $("adminGenealogyError").textContent = friendlyError(error, "계보 데이터를 불러오지 못했습니다. RUN_022를 먼저 실행해 주세요.");
      $("adminGenealogyStage").innerHTML = "";
      return;
    }
    const snapshot = snapshotResult.data?.[0];
    if (!snapshot) {
      $("adminGenealogyMeta").textContent = "수집된 계보 데이터가 없습니다.";
      $("adminGenealogyStage").innerHTML = "";
      return;
    }
    try {
      const payload = typeof snapshot.payload === "string" ? JSON.parse(snapshot.payload) : snapshot.payload;
      genealogyPayload = payload;
      genealogyPayloadName = `${user?.name || "사용자"}-${(user?.username || snapshot.source_account_id || "data")}-${String(snapshot.collected_at || "").slice(0, 10)}`;
      $("adminGenealogyDownload").hidden = false;
      const model = buildPerformanceModel(payload);
      const rootId = [user?.member_no, snapshot.source_account_id, model.rows[0]?.userId]
        .map(String).find((id) => model.byId.has(id));
      $("adminGenealogyMeta").textContent = `수집 ${date(snapshot.collected_at)} · NRC 계정 ${snapshot.source_account_id || "-"} · 계보 ${model.rows.length.toLocaleString()}명`;
      const plans = plansResult.data || [];
      $("adminPlanSummary").innerHTML = plans.length
        ? plans.map((plan) => `<article><b>${safe(plan.top_member_id)} · ${plan.status === "DONE" ? "완료" : "진행"}</b><span>목표 대 ${Number(plan.top_major_target || 0).toLocaleString()} / 소 ${Number(plan.top_minor_target || 0).toLocaleString()} NV</span><span>결과 대 ${Number(plan.top_major_nv || 0).toLocaleString()} / 소 ${Number(plan.top_minor_nv || 0).toLocaleString()} NV</span></article>`).join("")
        : '<p class="help">저장된 마감 계획이 없습니다.</p>';
      genealogyModel = model;
      genealogyHomeId = rootId;
      genealogyFocusId = rootId;
      genealogyZoom = 1;
      $("adminZoomReset").textContent = "100%";
      genealogyBase = { userId: button.dataset.adminUser, payload, model, meta: $("adminGenealogyMeta").textContent };
      adminWeek.offset = 0;
      adminWeek.phase = "before";
      renderAdminWeek();
    } catch (parseError) {
      $("adminGenealogyError").textContent = friendlyError(parseError, "계보 데이터 형식을 읽지 못했습니다.");
      $("adminGenealogyStage").innerHTML = "";
    }
  };
  $("adminWeekPrev").onclick = () => {
    if (adminWeek.offset > ADMIN_WEEK_BACK_LIMIT) adminWeek.offset -= 1;
    renderAdminWeek();
  };
  $("adminWeekNext").onclick = () => {
    if (adminWeek.offset < 0) adminWeek.offset += 1;
    renderAdminWeek();
  };
  $("adminWeekPhase").querySelectorAll("[data-phase]").forEach((button) => {
    button.onclick = () => {
      adminWeek.phase = button.dataset.phase;
      renderAdminWeek();
    };
  });
  $("adminTreeHome").onclick = () => { genealogyFocusId = genealogyHomeId; renderAdminTree(); };
  $("adminTreeUp").onclick = () => {
    const parentId = genealogyModel?.byId.get(genealogyFocusId)?.ppId;
    if (parentId && genealogyModel.byId.has(String(parentId))) {
      genealogyFocusId = String(parentId); renderAdminTree();
    }
  };
  $("adminZoomOut").onclick = () => setAdminZoom(genealogyZoom - 0.1);
  $("adminZoomIn").onclick = () => setAdminZoom(genealogyZoom + 0.1);
  $("adminZoomReset").onclick = () => setAdminZoom(1);
  $("adminGenealogyTree").onclick = (event) => {
    const node = event.target.closest("[data-member]");
    if (node && genealogyModel?.byId.has(node.dataset.member)) {
      genealogyFocusId = node.dataset.member; renderAdminTree();
    }
  };
  const canvas = $("adminGenealogyTree");
  let panActive = false, panMoved = false, panCaptured = false,
    panX = 0, panY = 0, panLeft = 0, panTop = 0;
  canvas.onpointerdown = (event) => {
    if (event.button !== 0) return;
    panActive = true; panMoved = false; panX = event.clientX; panY = event.clientY;
    panLeft = canvas.scrollLeft; panTop = canvas.scrollTop;
  };
  canvas.onpointermove = (event) => {
    if (!panActive) return;
    const dx = event.clientX - panX, dy = event.clientY - panY;
    if (!panMoved && Math.abs(dx) + Math.abs(dy) > 6) {
      panMoved = true; panCaptured = true; canvas.classList.add("dragging");
      canvas.setPointerCapture(event.pointerId);
    }
    if (panMoved) { canvas.scrollLeft = panLeft - dx; canvas.scrollTop = panTop - dy; }
  };
  const stopPan = (event) => {
    panActive = false; canvas.classList.remove("dragging");
    if (panCaptured && canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    panCaptured = false;
  };
  canvas.onpointerup = stopPan;
  canvas.onpointercancel = stopPan;
  canvas.addEventListener("click", (event) => {
    if (!panMoved) return;
    event.preventDefault(); event.stopPropagation(); panMoved = false;
  }, true);
  await load();
  await loadJobs();
}
