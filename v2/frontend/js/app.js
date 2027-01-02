import { maskNo } from "./member-no.js?v=20261213-11";
import {
  supabase,
  signUp,
  signIn,
  currentProfile,
  setRememberLogin,
} from "./supabase.js?v=20260829-34";
import {
  installRecoveryUi, signupQuiz, saveSignupQuiz, mountRecoverySettings, enforcePasswordChange,
} from "./account-recovery.js?v=20261108-1";
import { customersPage } from "./customers.js?v=20261229-1";
import { disableRechargePush } from "./recharge-tools.js?v=20261225-1";
import { activityPage } from "./activity.js?v=20260916-4";
import {
  checklistItemCount,
  checklistPage,
} from "./checklist.js?v=20260906-31";
import { educationPage, educationGo, eduSubHtml } from "./education.js?v=20261128-3";
import { closingPage, commissionPage } from "./finance.js?v=20261224-2";
import { performancePage } from "./performance.js?v=20261213-11";
import { manualClosePage } from "./manual-close.js?v=20261213-11";
import { customTreePage } from "./custom-tree.js?v=20261213-21";
import { closingLabPage } from "./closing-lab.js?v=20261215-6";
import { recordsPage } from "./records.js?v=20261230-1";
import { scheduleTimeNote, missingRecordSchedules, scheduleKind } from "./schedule-hint.js?v=20261212-5";
import { teamPage } from "./team.js?v=20261101-10";
import { localDate, monthRange } from "./date.js?v=20260829-25";
import { weekAt, weekDashboard, monthDates, nextDate, kstDate, closingRound, reviewableClosingDates } from "./records-logic.js?v=20261216-1";
import { memberLineMetrics } from "./line-metrics.js?v=20261108-2";
import { friendlyError } from "./errors.js?v=20260830-1";
import { allowanceSimPage } from "./allowance-sim.js?v=20261217-6";
import { adminPage, isAppAdmin } from "./admin.js?v=20261230-2";
import { consumerAdminPage } from "./consumer-admin.js?v=20270101-6";
import { mountConsumerAccounts } from "./consumer-accounts.js?v=20270101-5";
import { runQueuedLookup } from "./lookup-queue.js?v=20261130-1";
import { installShiftWheelZoom } from "./tree-zoom.js?v=20261213-9";
// 계보도가 있는 모든 화면: Shift + 마우스 휠로 확대·축소(tree-zoom.js).
installShiftWheelZoom();
import {
  loadManualLinks,
  mergeManualLinks,
  addManualLink,
  removeManualLink,
} from "./genealogy-links.js?v=20260831-1";
import {
  installInteractionTracking,
  setTelemetryPage,
  setTelemetryUser,
  trackEvent,
} from "./telemetry.js?v=20260831-2";
const $ = (id) => document.getElementById(id);
let me = null,
  authMode = "login",
  appAdmin = false,
  trackingInstalled = false;
const menus = [
  ["home", "홈"],
  ["customers", "고객"],
  ["activity", "활동"],
  ["checklist", "체크"],
  ["education", "교육"],
  ["organization", "조직"],
  ["mytree", "내 계보도"],
  ["records", "기록"],
  ["performance", "실적"],
  ["commission", "수당"],
  ["closing", "마감"],
  ["team", "팀"],
  ["settings", "설정"],
  ["consumeradmin", "소비자관리"],
  ["admin", "오류확인"],
  ["allowancesim", "수당시뮬"],
];
const adminOnlyMenus = new Set(["admin", "allowancesim", "consumeradmin"]);
const visibleMenus = () => menus.filter(([id]) => !adminOnlyMenus.has(id) || appAdmin);
const bottomNavIds = ["home", "customers", "activity", "closing"];
function nav() {
  const html = visibleMenus()
    .map(
      ([id, label]) =>
        `<button data-page="${id}">${label}</button>` +
        (id === "education" ? eduSubHtml("nav-sub") : ""),
    )
    .join("");
  $("topNav").innerHTML = html;
  document.querySelectorAll("#topNav [data-edu]").forEach((b) => (b.onclick = () => educationGo(b.dataset.edu)));
  const byId = new Map(menus);
  $("bottomNav").innerHTML = bottomNavIds
    .map((id) => [id, byId.get(id)])
    .concat([["more", "더보기"]])
    .map(([id, label]) => `<button data-page="${id}">${label}</button>`)
    .join("");
  document
    .querySelectorAll("[data-page]")
    .forEach((b) => (b.onclick = () => show(b.dataset.page)));
}
async function quickAmountEntry(field, label) {
  const raw = prompt(`${label} 금액(원)을 입력하세요.`, "");
  if (raw === null) return;
  const amount = Number(String(raw).replace(/[^0-9]/g, ""));
  if (!amount) return;
  const date = localDate();
  const { data: existing } = await supabase
    .from("daily_activities")
    .select(field)
    .eq("owner_id", me.id)
    .eq("activity_date", date)
    .maybeSingle();
  const next = Number(existing?.[field] || 0) + amount;
  await supabase.from("daily_activities").upsert(
    {
      owner_id: me.id,
      activity_date: date,
      [field]: next,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "owner_id,activity_date" },
  );
  await home();
}
let homeEditing = false;
const homeHiddenKey = () => `home-hidden-${me.id}`;
function getHiddenCards() {
  try {
    return JSON.parse(localStorage.getItem(homeHiddenKey()) || "[]");
  } catch {
    return [];
  }
}
function setHiddenCards(list) {
  try {
    localStorage.setItem(homeHiddenKey(), JSON.stringify(list));
  } catch {}
}
function renderHomeCustomization() {
  const zone = $("homeSummary");
  if (!zone) return;
  const cards = Array.from(zone.querySelectorAll(".removable")),
    hidden = getHiddenCards();
  cards.forEach((card) => {
    card.hidden = hidden.includes(card.dataset.key);
    const btn = card.querySelector(".card-remove");
    if (btn)
      btn.onclick = () => {
        setHiddenCards([...new Set([...getHiddenCards(), card.dataset.key])]);
        renderHomeCustomization();
      };
  });
  zone.classList.toggle("editing", homeEditing);
  const hiddenCards = cards.filter((c) => hidden.includes(c.dataset.key)),
    tray = $("addTray");
  tray.innerHTML = hiddenCards
    .map(
      (c) =>
        `<button class="add-chip" type="button" data-key="${c.dataset.key}">+ ${safe(c.dataset.label)}</button>`,
    )
    .join("");
  tray.hidden = !homeEditing || !hiddenCards.length;
  tray.querySelectorAll("[data-key]").forEach((chip) => {
    chip.onclick = () => {
      setHiddenCards(getHiddenCards().filter((k) => k !== chip.dataset.key));
      renderHomeCustomization();
    };
  });
}
function computeBankBalance(currentBalance) {
  return (
    Number(me.bank_balance_base || 0) +
    (Number(me.bank_balance_anchor || 0) - currentBalance)
  );
}
async function moveBalance() {
  const raw = prompt("요금이동 금액(원)을 입력하세요.", "");
  if (raw === null) return;
  const amount = Number(String(raw).replace(/[^0-9]/g, ""));
  if (!amount) return;
  const current = await fetchCurrentBalance();
  const next = current + amount;
  const { error } = await supabase.from("daily_activities").upsert(
    {
      owner_id: me.id,
      activity_date: localDate(),
      balance: next,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "owner_id,activity_date" },
  );
  if (error) {
    alert(friendlyError(error, "요금이동을 저장하지 못했습니다."));
    return;
  }
  await home();
}
async function fetchCurrentBalance() {
  const { data } = await supabase
    .from("daily_activities")
    .select("balance")
    .eq("owner_id", me.id)
    .lte("activity_date", localDate())
    .order("activity_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  return Number(data?.balance || 0);
}
async function openBalanceDialog() {
  const currentBalance = await fetchCurrentBalance();
  $("balanceFeeInput").value = currentBalance;
  $("balanceBankInput").value = Math.round(
    computeBankBalance(currentBalance),
  );
  $("balanceNrcPayInput").value = Number(me.nrc_pay_balance || 0);
  $("balanceDialogError").textContent = "";
  $("balanceDialog").showModal();
}
async function submitBalanceDialog(e) {
  e.preventDefault();
  const fee = Number($("balanceFeeInput").value || 0),
    bank = Number($("balanceBankInput").value || 0),
    nrcPay = Number($("balanceNrcPayInput").value || 0);
  if (!Number.isFinite(fee) || !Number.isFinite(bank) || !Number.isFinite(nrcPay))
    return;
  const [feeResult, bankResult] = await Promise.all([
    supabase.from("daily_activities").upsert(
      {
        owner_id: me.id,
        activity_date: localDate(),
        balance: fee,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "owner_id,activity_date" },
    ),
    supabase
      .from("profiles")
      .update({
        bank_balance_base: bank,
        bank_balance_anchor: fee,
        nrc_pay_balance: nrcPay,
      })
      .eq("id", me.id),
  ]);
  const error = feeResult.error || bankResult.error;
  if (error) {
    $("balanceDialogError").textContent = friendlyError(
      error,
      "잔액을 저장하지 못했습니다.",
    );
    return;
  }
  me.bank_balance_base = bank;
  me.bank_balance_anchor = fee;
  me.nrc_pay_balance = nrcPay;
  $("balanceDialog").close();
  await home();
}
async function home() {
  homeEditing = false;
  $("content").classList.add("home-view");
  $("editHomeBtn").hidden = false;
  $("editHomeBtn").classList.remove("active");
  $("editHomeBtn").onclick = () => {
    homeEditing = !homeEditing;
    $("editHomeBtn").classList.toggle("active", homeEditing);
    renderHomeCustomization();
  };
  const frag = $("homeTemplate").content.cloneNode(true);
  $("content").replaceChildren(frag);
  $("content").querySelector(".hero").insertAdjacentHTML(
    "afterend",
    `<section class="card home-actions"><button class="primary" id="homeAddCustomer" type="button">${icon('<path d="M12 5v14M5 12h14"/>')} 고객 등록</button><div class="customer-quick-actions"><button class="secondary compact" id="homeQuickTransfer" type="button">${icon('<path d="M4 17V7a2 2 0 0 1 2-2h7l7 7-7 7H6a2 2 0 0 1-2-2Z"/>')} 신규개통양도</button><button class="secondary compact" id="homeQuickRepurchase" type="button">${icon('<path d="M17 2.1 21 6l-4 3.9M3 12v-1a4 4 0 0 1 4-4h14M7 21.9 3 18l4-3.9M21 12v1a4 4 0 0 1-4 4H3"/>')} 재구매양도</button></div></section>`,
  );
  $("content").querySelector(".home-summary").insertAdjacentHTML(
    "afterend",
    `<details class="card home-nrc" id="homeNrcSection"${localStorage.getItem("homeNrcOpen") === "1" ? " open" : ""}><summary><h2 class="card-title">${icon('<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>')}NRC 매출 대시보드</h2><p class="help" id="homeNrcUpdated">최근 수집 데이터를 불러오는 중...</p></summary><div id="homePcStatus" class="pc-status-badge"><span class="device-dot"></span><span>수집 PC 상태 확인 중...</span></div><div id="homeCollectStatus" class="connection-status" hidden></div><div id="homeCollectError" class="error"></div><button class="secondary home-collect-btn" id="homeCollect" type="button">매출받기 (마감할 때만 눌러도 됩니다)</button><div class="nrc-week-nav" id="nrcWeekNav"><button type="button" id="nrcWeekPrev" aria-label="이전 주차">◀</button><b id="nrcWeekTitle"></b><button type="button" id="nrcWeekNext" aria-label="다음 주차">▶</button><span class="rc-badge" id="nrcWeekBadge">진행 중</span><span class="nrc-week-phase" id="nrcWeekPhase" hidden><button type="button" data-phase="before" class="active">마감 전</button><button type="button" data-phase="after">마감 후</button></span></div><div id="homeNrcDashboard"><p class="help">수집된 매출 데이터가 없습니다.</p></div></details>`,
  );
  $("homeNrcSection").addEventListener("toggle", (e) =>
    localStorage.setItem("homeNrcOpen", e.target.open ? "1" : "0"),
  );
  loadHomePcStatus();
  $("content").insertAdjacentHTML(
    "beforeend",
    `<section class="card"><h2 class="card-title">${icon('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>')}알림</h2><div id="homeAlerts" class="home-alerts"><p class="help">알림을 불러오는 중...</p></div></section>
<dialog id="balanceDialog"><div class="dialog-head"><h2>잔액 입력</h2><button type="button" id="balanceDialogClose">×</button></div><form id="balanceForm"><label>요금잔액(원)<input id="balanceFeeInput" type="number" min="0" inputmode="numeric"></label><label>은행잔액(원) · 카카오뱅크 충전계좌<input id="balanceBankInput" type="number" min="0" inputmode="numeric"></label><label>NRC Pay 잔액(원) · 링크페이 카드결제<input id="balanceNrcPayInput" type="number" min="0" inputmode="numeric"></label><p class="help">저장하면 이후부터는 요금 차감/충전에 따라 은행잔액이 자동으로 계산됩니다. NRC Pay는 직접 입력한 값 그대로 유지됩니다.</p><div id="balanceDialogError" class="error"></div><div class="customer-actions"><button type="button" class="secondary" id="balanceDialogCancel">취소</button><button class="primary" type="submit">저장</button></div></form></dialog>`,
  );
  $("homeCollect").onclick = runHomeCollection;
  $("homeAddCustomer").onclick = () => show("customers", { openAdd: true });
  $("homeQuickTransfer").onclick = () =>
    quickAmountEntry("new_transfer", "신규개통양도");
  $("homeQuickRepurchase").onclick = () =>
    quickAmountEntry("repurchase", "재구매양도");
  $("balanceChargeBtn").onclick = moveBalance;
  $("balanceEditBtn").onclick = openBalanceDialog;
  $("balanceForm").onsubmit = submitBalanceDialog;
  $("balanceDialogClose").onclick = () => $("balanceDialog").close();
  $("balanceDialogCancel").onclick = () => $("balanceDialog").close();
  // ---- NRC 매출 대시보드 주차 이동: 이번 주차는 최신 수집값, 지난 주차는 기록 탭에 저장된 값(마감 전·후) ----
  let nrcLive = null;
  const nrcWeek = { offset: 0, phase: "before", token: 0 },
    NRC_WEEK_BACK_LIMIT = -48, // 12개월
    mdText = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`,
    noLiveHtml = '<p class="help">수집된 매출 데이터가 없습니다.</p>',
    renderNrcWeek = async () => {
      const week = weekAt(kstDate(new Date()), nrcWeek.offset),
        past = nrcWeek.offset < 0;
      $("nrcWeekTitle").textContent = `${week.round}주차 ${mdText(week.from)} ~ ${mdText(week.to)}`;
      $("nrcWeekPrev").disabled = nrcWeek.offset <= NRC_WEEK_BACK_LIMIT;
      $("nrcWeekNext").disabled = nrcWeek.offset >= 0;
      $("nrcWeekBadge").textContent = past ? "완료" : "진행 중";
      $("nrcWeekBadge").classList.toggle("rc-badge-wait", !past);
      $("nrcWeekPhase").hidden = !past;
      $("nrcWeekPhase").querySelectorAll("[data-phase]").forEach((button) => button.classList.toggle("active", button.dataset.phase === nrcWeek.phase));
      const token = ++nrcWeek.token;
      if (!past) {
        $("homeNrcDashboard").innerHTML = nrcLive ? nrcLive.html : noLiveHtml;
        if (nrcLive) $("homeNrcUpdated").textContent = nrcLive.updated;
        return;
      }
      const memberNo = Number(String(me.member_no || "").replace(/[^0-9]/g, ""));
      if (!memberNo) {
        $("homeNrcDashboard").innerHTML = '<p class="help">프로필에 회원번호가 없어 지난 주차를 볼 수 없습니다. 설정 > 내 정보에서 회원번호를 입력해 주세요.</p>';
        return;
      }
      $("homeNrcDashboard").innerHTML = '<p class="help">불러오는 중...</p>';
      try {
        const after = nrcWeek.phase === "after";
        const [records, verification] = await Promise.all([
          fetchWeekRecords(week.month, memberNo),
          after ? supabase.from("nrc_closing_reviews")
            .select("rank_name,certified_rank,total_lines,real_lines,checked_at")
            .eq("owner_id", me.id).eq("member_no", String(memberNo)).eq("closing_date", week.to)
            .order("checked_at", { ascending: false }).limit(1).maybeSingle() : null,
        ]);
        if (token !== nrcWeek.token) return; // 읽는 사이 다른 주차로 옮겼으면 그대로 둔다
        if (verification?.error) throw verification.error;
        const review = verification?.data;
        const info = weekDashboard({ rows: records.rows, finalRows: records.finalRows, memberNo, month: week.month, round: week.round }),
          side = after ? info.after : info.before,
          caption = after ? (info.afterStrict ? `${mdText(nextDate(week.to))} 새벽 최종마감 기록` : `${side ? mdText(side.date) : mdText(nextDate(week.to))} 기록`) : `${mdText(week.to)} 저녁 기록`;
        const sourceLabel = review ? `본사 전회차 확인 ${timeLabel(review.checked_at)}` : caption;
        $("homeNrcUpdated").textContent = `${week.round}주차 ${after ? "마감 후" : "마감 전"} · ${sourceLabel}`;
        if (!side && !review) {
          $("homeNrcDashboard").innerHTML = `<p class="help">${week.round}주차 ${after ? "마감 후" : "마감 전"} 기록이 없습니다.</p>`;
          return;
        }
        const show = (value) => (value == null ? "-" : number(value));
        $("homeNrcDashboard").innerHTML =
          nrcDashboardHtml({ own: show(side?.own), major: show(side?.major), minor: show(side?.minor),
            rank: safe(review?.rank_name || side?.rank || "-"), certified: safe(review?.certified_rank || "-"),
            lines: [show(review?.total_lines ?? side?.totalLines), "-", show(review?.real_lines ?? side?.realLines), "-"], org: ["-", "-"] }) +
          (review ? `<p class="help">직급·총회선·실회선은 ${timeLabel(review.checked_at)}에 본사 전회차에서 확인한 값입니다.</p>`
            : '<p class="help">직급과 회선은 해당 주차의 수집 당시 값입니다.</p>');
      } catch (error) {
        if (token === nrcWeek.token) $("homeNrcDashboard").innerHTML = `<p class="error">지난 주차를 불러오지 못했습니다: ${safe(friendlyError(error, "잠시 후 다시 시도해 주세요."))}</p>`;
      }
    };
  $("nrcWeekPrev").onclick = () => {
    if (nrcWeek.offset > NRC_WEEK_BACK_LIMIT) nrcWeek.offset -= 1;
    renderNrcWeek();
  };
  $("nrcWeekNext").onclick = () => {
    if (nrcWeek.offset < 0) nrcWeek.offset += 1;
    renderNrcWeek();
  };
  $("nrcWeekPhase").querySelectorAll("[data-phase]").forEach((button) => {
    button.onclick = () => {
      nrcWeek.phase = button.dataset.phase;
      renderNrcWeek();
    };
  });
  renderNrcWeek();
  const date = new Date(),
    today = localDate(date),
    month = today.slice(0, 7),
    { start, end } = monthRange(month),
    [customers, activity, checks, closing, snapshot] = await Promise.all([
      supabase.from("customers").select("*").eq("owner_id", me.id),
      supabase
        .from("daily_activities")
        .select("*")
        .eq("owner_id", me.id)
        .gte("activity_date", start)
        .lte("activity_date", end)
        .order("activity_date", { ascending: true }),
      supabase.from("checklist_progress").select("*").eq("owner_id", me.id),
      supabase
        .from("closing_sales")
        .select("*")
        .eq("owner_id", me.id)
        .eq("year", date.getFullYear())
        .eq("month", date.getMonth() + 1),
      supabase
        .from("nrc_sync_snapshots")
        .select("source_account_id,payload,collected_at")
        .eq("owner_id", me.id)
        .eq("snapshot_type", "combined")
        .order("collected_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
  const failed = [customers, activity, checks, closing, snapshot]
    .map((result) => result.error)
    .find(Boolean);
  if (failed) {
    $("homeAlerts").innerHTML =
      `<article>⚠️ ${safe(friendlyError(failed, "데이터를 불러오지 못했습니다. 잠시 후 새로고침해 주세요."))}</article>`;
    return;
  }
  const cs = customers.data || [],
    acts = activity.data || [],
    todayAct = acts.find((r) => r.activity_date === today),
    monthActivation = cs.filter((c) =>
      c.activation_date?.startsWith(month),
    ).length;
  if (snapshot.data) {
    const payload =
        typeof snapshot.data.payload === "string"
          ? JSON.parse(snapshot.data.payload)
          : snapshot.data.payload || {},
      salesRows = payload.members || [],
      treeRows = payload.rstLst || [],
      memberNo = String(me.member_no || snapshot.data.source_account_id || ""),
      sale =
        salesRows.find((item) => String(item.userId) === memberNo) ||
        salesRows[0] ||
        {},
      tree =
        treeRows.find((item) => String(item.userId) === memberNo) ||
        treeRows[0] ||
        {},
      own = Number(sale.ordPv ?? tree.ordPv ?? 0),
      major = Number(sale.maxPv ?? tree.maxPv ?? 0),
      minor = Number(sale.minPv ?? tree.minPv ?? 0),
      rank = sale.rankName || tree.rankName || "회원",
      certified = sale.rankMaxName || tree.rankMaxName || "회원";
    const consumer = payload.consumerSummary || null;
    $("homeNrcUpdated").textContent =
      `최종 업데이트 ${new Date(snapshot.data.collected_at).toLocaleString("ko-KR")}`;
    nrcLive = {
      updated: `최종 업데이트 ${new Date(snapshot.data.collected_at).toLocaleString("ko-KR")}`,
      html: nrcDashboardHtml({
        own: number(own),
        major: number(major),
        minor: number(minor),
        rank: safe(rank),
        certified: safe(certified),
        lines: [
          consumer ? number(consumer["총회선"]) : "미수집",
          consumer ? number(consumer["실인증회선"]) : "-",
          consumer ? number(consumer["실회선"]) : "-",
          consumer ? `${number(consumer["KT망"])} / ${number(consumer["LG망"])}` : "-",
        ],
        org: [`${treeRows.length.toLocaleString()}명`, `${treeRows.filter((item) => String(item.status) === "1" && !item.dormant).length.toLocaleString()}명`],
      }),
    };
    renderNrcWeek();
  }
  const todayActivationCount = cs.filter(
    (c) => c.activation_date === today,
  ).length;
  $("todayActivations").textContent = `${todayActivationCount}건`;
  $("heroSub").textContent =
    `신규 ${Number(todayAct?.new_transfer || 0) ? 1 : 0}건 · 재구매 ${Number(todayAct?.repurchase || 0) ? 1 : 0}건`;
  $("newTransfer").textContent =
    `${Number(todayAct?.new_transfer || 0).toLocaleString()}원`;
  $("repurchase").textContent =
    `${Number(todayAct?.repurchase || 0).toLocaleString()}원`;
  const currentBalance = await fetchCurrentBalance();
  $("balance").textContent = `${currentBalance.toLocaleString()}원`;
  $("bankBalance").textContent =
    `${Math.round(computeBankBalance(currentBalance)).toLocaleString()}원`;
  $("nrcPayBalance").textContent =
    `${Number(me.nrc_pay_balance || 0).toLocaleString()}원`;
  $("attendance").textContent = `${Number(todayAct?.attendance || 0)}명`;
  renderHomeCustomization();
  const postingCount = acts.reduce(
    (s, r) =>
      s +
      Object.values(r.content?.postings || {}).reduce(
        (a, b) => a + Number(b || 0),
        0,
      ),
    0,
  );
  $("monthlyBasic").innerHTML =
    `<div><span>개통</span><b>${monthActivation}건</b></div><div><span>포스팅</span><b>${postingCount}건</b></div>`;
  const roundsByNumber = new Map(
      (closing.data || []).map((row) => [row.round, row]),
    ),
    roundRows = [1, 2, 3, 4].map((round) => {
      const row = roundsByNumber.get(round) || {};
      return {
        round,
        auto: Number(row.auto_sales_a || 0) + Number(row.auto_sales_b || 0),
        done:
          Number(row.closing_sales_a || 0) + Number(row.closing_sales_b || 0),
      };
    }),
    doneTotal = roundRows.reduce((s, r) => s + r.done, 0);
  $("roundBody").innerHTML = roundRows
    .map(
      (r) =>
        `<tr><th>${r.round}차</th><td>${r.auto.toLocaleString()}원</td><td>${r.done.toLocaleString()}원</td></tr>`,
    )
    .join("");
  $("roundFoot").innerHTML =
    `<tr><th>합계</th><td></td><td>${doneTotal.toLocaleString()}원</td></tr>`;
  const tasks = (todayAct?.tasks || []).filter(Boolean);
  $("todayTasks").innerHTML = tasks.length
    ? tasks.map((t) => `<li>${safe(t)}</li>`).join("")
    : "<li>오늘 할 일이 등록되지 않았습니다.</li>";
  const alerts = [];
  if (!todayAct) alerts.push("오늘 일일업무일지가 없습니다.");
  const completedKeys = new Set(
      (checks.data || []).filter((r) => r.checked).map((r) => r.item_key),
    ),
    incomplete = Math.max(0, checklistItemCount - completedKeys.size);
  if (incomplete) alerts.push(`미완료 체크리스트 ${incomplete}개가 있습니다.`);
  const old =
    snapshot.data?.collected_at &&
    Date.now() - new Date(snapshot.data.collected_at) > 86400000;
  if (!snapshot.data) alerts.push("수집된 NRC JSON이 없습니다.");
  else if (old) alerts.push("NRC JSON이 24시간 이상 업데이트되지 않았습니다.");
  $("homeAlerts").innerHTML = alerts.length
    ? alerts.map((a) => `<article>🔔 ${a}</article>`).join("")
    : '<p class="help">현재 긴급한 알림이 없습니다.</p>';
}
async function show(page, options) {
  if (adminOnlyMenus.has(page) && !appAdmin) page = "home";
  setTelemetryPage(page);
  trackEvent("page_view", page);
  document
    .querySelectorAll("[data-page]")
    .forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  const eduSub = document.querySelector("#topNav .nav-sub");
  if (eduSub) eduSub.classList.toggle("open", page === "education");
  $("content").classList.toggle("home-view", page === "home");
  $("editHomeBtn").hidden = page !== "home";
  if (page === "home") return home();
  if (page === "customers") return customersPage($("content"), me, options);
  if (page === "activity") return activityPage($("content"), me);
  if (page === "checklist") return checklistPage($("content"), me);
  if (page === "education") return educationPage($("content"), me);
  if (page === "organization") return organizationDashboard();
  if (page === "mytree") return customTreePage($("content"), me, { lookupMember: lookupMemberOnPc, fetchSubtree: fetchSubtreeOnPc });
  if (page === "records") return recordsPage($("content"), me, { lookupMember: lookupMemberOnPc, fetchSubtree: fetchSubtreeOnPc, recordTools, openCollection: collection });
  if (page === "performance") {
    $("content").innerHTML =
      '<div class="view-tabs perf-subtabs"><button class="active" data-ptab="close" type="button">마감 계산</button><button data-ptab="lab" type="button">추천·제외</button><button data-ptab="sum" type="button">목표합 추천</button></div><div id="perfClose"><div id="mcHost"></div><details class="card" id="oldCalc" style="margin:8px 0"><summary><b>자동 추천 계산기 (기존 방식)</b></summary><div id="oldCalcHost"></div></details></div><div id="perfLab" hidden></div><div id="perfSum" hidden></div>';
    let labOpened = false;
    let sumOpened = false;
    document.querySelectorAll("[data-ptab]").forEach((button) => {
      button.onclick = () => {
        const which = button.dataset.ptab;
        document.querySelectorAll("[data-ptab]").forEach((item) => item.classList.toggle("active", item === button));
        $("perfClose").hidden = which !== "close";
        $("perfLab").hidden = which !== "lab";
        $("perfSum").hidden = which !== "sum";
        if (which === "lab" && !labOpened) {
          labOpened = true;
          closingLabPage($("perfLab"), me);
        }
        if (which === "sum" && !sumOpened) {
          sumOpened = true;
          closingLabPage($("perfSum"), me, { mode: "sum" });
        }
      };
    });
    manualClosePage($("mcHost"), me);
    return performancePage($("oldCalcHost"), me);
  }
  if (page === "commission") return commissionPage($("content"), me);
  if (page === "closing") return closingPage($("content"), me, (action) => show("customers", action));
  if (page === "team") return teamPage($("content"), me);
  if (page === "settings") return settings();
  if (page === "consumeradmin") return consumerAdminPage($("content"), me, { openAccountSettings: () => settings("collection"), request: cloudApi, preferredDevice: preferredCollectionDevice });
  if (page === "admin") return adminPage($("content"));
  if (page === "allowancesim") return allowanceSimPage($("content"));
  $("content").innerHTML =
    `<section class="card"><h2>더보기</h2><p class="help">전체 메뉴가 아래에 있습니다. PC와 모바일 어디서나 똑같이 사용할 수 있습니다.</p><div class="more-menu">${visibleMenus()
      .filter(([id]) => !bottomNavIds.includes(id))
      .map(([id, label]) => `<button data-page="${id}" type="button">${label}</button>`)
      .join("")}</div></section>`;
  $("content")
    .querySelectorAll("[data-page]")
    .forEach((b) => (b.onclick = () => show(b.dataset.page)));
}
async function organization() {
  $("content").innerHTML =
    `<section class="card"><div class="section-head"><div><h2>10단계 조직 현황</h2><p class="help" id="orgCollected">최신 수집 데이터를 불러오는 중...</p></div><button class="secondary compact" id="orgReload" type="button">새로고침</button></div><div class="org-summary" id="orgSummary"></div><label>회원 검색<input id="orgSearch" type="search" placeholder="이름 또는 회원번호"></label><div class="depth-filter" id="depthFilter"></div><div id="orgError" class="error"></div><div id="orgTree" class="org-tree"></div></section>`;
  $("orgReload").onclick = organization;
  try {
    const { data, error } = await supabase
      .from("nrc_sync_snapshots")
      .select("source_account_id,payload,collected_at")
      .eq("owner_id", me.id)
      .eq("snapshot_type", "combined")
      .order("collected_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      $("orgCollected").textContent = "저장된 조직 데이터가 없습니다.";
      $("orgTree").innerHTML =
        '<p class="help">PC의 수집 탭에서 먼저 JSON을 수집하세요.</p>';
      return;
    }
    const payload =
      typeof data.payload === "string"
        ? JSON.parse(data.payload)
        : data.payload;
    const sales = new Map(
      (payload.members || []).map((item) => [String(item.userId), item]),
    );
    const rows = (payload.rstLst || []).map((item) => ({
      ...item,
      ...(sales.get(String(item.userId)) || {}),
    }));
    const maxDepth = Math.max(0, ...rows.map((item) => Number(item.lv) || 0));
    $("orgCollected").textContent =
      `수집 ${new Date(data.collected_at).toLocaleString("ko-KR")} · NRC ${data.source_account_id || "-"}`;
    $("orgSummary").innerHTML =
      `<article><span>전체 회원</span><b>${rows.length.toLocaleString()}명</b></article><article><span>최대 단계</span><b>${maxDepth}단계</b></article><article><span>활동 회원</span><b>${rows.filter((item) => String(item.status) === "1" && !item.dormant).length.toLocaleString()}명</b></article>`;
    $("depthFilter").innerHTML =
      `<button class="active" data-depth="all">전체</button>${Array.from({ length: maxDepth + 1 }, (_, depth) => `<button data-depth="${depth}">${depth}단계</button>`).join("")}`;
    let depth = "all";
    const render = () => {
      const query = $("orgSearch").value.trim().toLowerCase();
      const filtered = rows.filter(
        (item) =>
          (depth === "all" || String(item.lv) === depth) &&
          (!query ||
            String(item.userName || "")
              .toLowerCase()
              .includes(query) ||
            String(item.userId || "").includes(query)),
      );
      $("orgTree").innerHTML = filtered.length
        ? filtered
            .map(
              (item) =>
                `<article class="org-member" style="--depth:${Math.min(Number(item.lv) || 0, 10)}"><div class="org-person"><span class="depth-badge">${Number(item.lv) || 0}</span><div><b>${safe(item.userName || "이름 없음")}</b><small>${safe(maskNo(item.userId))} · ${safe(item.rankName || "회원")} / ${safe(item.rankMaxName || "회원")}</small></div></div><div class="org-nv"><span>본인 NV<b>${number(item.ordPv)}</b></span><span>대실적<b>${number(item.maxPv)}</b></span><span>소실적<b>${number(item.minPv)}</b></span></div></article>`,
            )
            .join("")
        : '<p class="help">검색 결과가 없습니다.</p>';
    };
    $("orgSearch").oninput = render;
    $("depthFilter")
      .querySelectorAll("button")
      .forEach(
        (button) =>
          (button.onclick = () => {
            depth = button.dataset.depth;
            $("depthFilter")
              .querySelectorAll("button")
              .forEach((item) =>
                item.classList.toggle("active", item === button),
              );
            render();
          }),
      );
    render();
  } catch (err) {
    $("orgCollected").textContent = "조직 데이터를 불러오지 못했습니다.";
    $("orgError").textContent = friendlyError(err);
  }
}
const number = (value) => Number(value || 0).toLocaleString("ko-KR");
// NRC 매출 대시보드 본문. 값은 이미 화면에 쓸 글자로 만들어 받는다(최신 수집값과 지난 주차 기록이 같은 모양을 쓴다).
function nrcDashboardHtml(v) {
  const kpi = (label, value) => `<span>${label}<b>${value}</b></span>`;
  return `<div class="nrc-overview"><article><h3>본인 매출 현황</h3><div>${kpi("본인매출 NV", v.own)}${kpi("대실적", v.major)}${kpi("소실적", v.minor)}</div></article><article><h3>직급 현황</h3><div>${kpi("현재직급", v.rank)}${kpi("인증직급", v.certified)}</div></article><article><h3>소비자회선 현황</h3><div class="consumer-kpis">${kpi("총회선", v.lines[0])}${kpi("실인증회선", v.lines[1])}${kpi("실회선", v.lines[2])}${kpi("KT / LG", v.lines[3])}</div></article><article><h3>조직 현황</h3><div>${kpi("전체 회원", v.org[0])}${kpi("활동 회원", v.org[1])}</div></article></div><div class="nrc-gauges"><article><div class="nrc-gauge major"><span>대실적<b>${v.major}</b></span></div></article><article><div class="nrc-gauge minor"><span>소실적<b>${v.minor}</b></span></div></article></div>`;
}
// 지난 주차 값을 읽는다: 그 달의 일반 기록과 최종마감 기록(내 본코드·서브1·서브2). 달마다 한 번만 읽는다.
const weekRecordCache = new Map();
async function fetchWeekRecords(month, memberNo) {
  const key = `${me.id}|${month}`;
  if (weekRecordCache.has(key)) return weekRecordCache.get(key);
  const dates = monthDates(month),
    last = dates[dates.length - 1],
    codes = [memberNo, memberNo + 1, memberNo + 2].map(String),
    cols = "metric_date,user_id,rank_name,ord_pv,max_pv,min_pv,real_lines,consumer_total_lines",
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
  const result = { rows: dailyRes.data || [], finalRows };
  weekRecordCache.set(key, result);
  return result;
}
async function organizationTree() {
  $("content").innerHTML =
    `<section class="card genealogy-card"><div class="section-head"><div><h2>10단계 계보도</h2><p class="help" id="orgCollected">최신 데이터를 불러오는 중...</p></div><button class="secondary compact" id="orgReload" type="button">새로고침</button></div><div class="org-summary" id="orgSummary"></div><label>회원 검색<input id="orgSearch" type="search" placeholder="이름 또는 회원번호"></label><div id="orgError" class="error"></div><div id="genealogy" class="genealogy"></div></section><dialog id="memberDialog" class="member-dialog"><div class="dialog-head"><h2>본인 매출 현황</h2><button id="closeMember" type="button" aria-label="닫기">×</button></div><div id="memberDetail"></div></dialog>`;
  $("orgReload").onclick = organizationTree;
  try {
    const { data, error } = await supabase
      .from("nrc_sync_snapshots")
      .select("source_account_id,payload,collected_at")
      .eq("owner_id", me.id)
      .eq("snapshot_type", "combined")
      .order("collected_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      $("orgCollected").textContent = "저장된 조직 데이터가 없습니다.";
      $("genealogy").innerHTML =
        '<p class="help">수집 탭에서 먼저 JSON을 저장하세요.</p>';
      return;
    }
    const payload =
      typeof data.payload === "string"
        ? JSON.parse(data.payload)
        : data.payload;
    const sales = new Map(
      (payload.members || []).map((item) => [String(item.userId), item]),
    );
    const rows = (payload.rstLst || []).map((item) => ({
      ...item,
      ...(sales.get(String(item.userId)) || {}),
    }));
    const byId = new Map(rows.map((item) => [String(item.userId), item]));
    const consumerByMember = payload.consumerByMember || {};
    const children = new Map();
    rows.forEach((item) => {
      const parent = String(item.ppId || "");
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(item);
    });
    const roots = rows.filter(
      (item) => !item.ppId || !byId.has(String(item.ppId)),
    );
    const maxDepth = Math.max(0, ...rows.map((item) => Number(item.lv) || 0));
    $("orgCollected").textContent =
      `수집 ${new Date(data.collected_at).toLocaleString("ko-KR")} · NRC ${data.source_account_id || "-"}`;
    $("orgSummary").innerHTML =
      `<article><span>전체 회원</span><b>${rows.length.toLocaleString()}명</b></article><article><span>최대 단계</span><b>${maxDepth}단계</b></article><article><span>활동 회원</span><b>${rows.filter((item) => String(item.status) === "1" && !item.dormant).length.toLocaleString()}명</b></article>`;
    const node = (item) =>
      `<li><button class="genealogy-node" data-member="${safe(item.userId)}" type="button"><span class="depth-badge">${Number(item.lv) || 0}</span><span><b>${safe(item.userName || "이름 없음")}</b><small>${safe(maskNo(item.userId))} · ${safe(item.rankName || "회원")}</small></span><em>${number(item.ordPv)} NV</em></button>${(children.get(String(item.userId)) || []).length ? `<ul>${(children.get(String(item.userId)) || []).map(node).join("")}</ul>` : ""}</li>`;
    const openDetail = (item) => {
      const parent = byId.get(String(item.ppId || ""));
      $("memberDetail").innerHTML =
        `<table class="detail-table"><tbody><tr><th>성명</th><td>${safe(item.userName || "—")}</td><th>회원번호</th><td>${safe(maskNo(item.userId || "—"))}</td></tr><tr><th>현재직급</th><td>${safe(item.rankName || "회원")}</td><th>인증직급</th><td>${safe(item.rankMaxName || "회원")}</td></tr><tr><th>본인매출 NV</th><td>${number(item.ordPv)}</td><th>정산 적용 NV</th><td>${number(item.ordPv)}</td></tr><tr><th>대실적(실시간)</th><td>${number(item.maxPv)}</td><th>소실적(실시간)</th><td>${number(item.minPv)}</td></tr><tr><th>상위회원</th><td>${parent ? safe(parent.userName) : "—"}</td><th>계보 단계</th><td>${Number(item.lv) || 0}단계</td></tr><tr><th>활동 상태</th><td>${item.dormant ? "휴면" : String(item.status) === "1" ? "활동" : "비활동"}</td><th>가입일</th><td>${safe(item.regDate || "—")}</td></tr></tbody></table><p class="detail-note">※ 현재 수집 JSON에 존재하는 값만 표시합니다.</p>`;
      $("memberDialog").showModal();
    };
    const bindNodes = () =>
      document
        .querySelectorAll(".genealogy-node")
        .forEach(
          (button) =>
            (button.onclick = () =>
              openDetail(byId.get(button.dataset.member))),
        );
    const renderTree = () => {
      $("genealogy").innerHTML =
        `<ul class="genealogy-root">${roots.map(node).join("")}</ul>`;
      bindNodes();
    };
    $("orgSearch").oninput = () => {
      const query = $("orgSearch").value.trim().toLowerCase();
      if (!query) return renderTree();
      const matches = rows.filter(
        (item) =>
          String(item.userName || "")
            .toLowerCase()
            .includes(query) || String(item.userId || "").includes(query),
      );
      $("genealogy").innerHTML = matches.length
        ? `<div class="genealogy-search">${matches.map((item) => `<button class="genealogy-node" data-member="${safe(item.userId)}" type="button"><span class="depth-badge">${Number(item.lv) || 0}</span><span><b>${safe(item.userName || "이름 없음")}</b><small>${safe(maskNo(item.userId))} · ${safe(item.rankName || "회원")}</small></span><em>${number(item.ordPv)} NV</em></button>`).join("")}</div>`
        : '<p class="help">검색 결과가 없습니다.</p>';
      bindNodes();
    };
    $("closeMember").onclick = () => $("memberDialog").close();
    $("memberDialog").onclick = (event) => {
      if (event.target === $("memberDialog")) $("memberDialog").close();
    };
    renderTree();
  } catch (err) {
    $("orgCollected").textContent = "계보도를 불러오지 못했습니다.";
    $("orgError").textContent = friendlyError(err);
  }
}
async function organizationDashboard(targetOwner) {
  $("content").innerHTML =
    `<section class="card"><div class="section-head"><div><h2>${targetOwner ? `${safe(targetOwner.name)}의 조직 현황` : "조직 현황"}</h2><p class="help" id="orgCollected">최신 데이터를 불러오는 중...</p></div><button class="secondary compact" id="orgReload" type="button">새로고침</button></div>${targetOwner ? `<button class="secondary compact" id="orgBack" type="button">← 내 조직으로</button>` : ""}<div class="view-tabs"><button class="active" data-view="list" type="button">하위 매출 현황</button><button data-view="tree" type="button">계보도</button></div><details class="genealogy-link-manager"><summary>계보 연결이 끊긴 사람 수동으로 잇기</summary><p class="help">앤텔레콤 사이트는 계보를 10단계까지만 보여줘서, 활동하는 사람이 없어 끊긴 구간은 자동으로 이어지지 않습니다. 여기서 이어 붙이면 화면에서만 연결되어 보이고(수동 표시), 실적·NV 집계에는 들어가지 않습니다.</p><form id="manualLinkForm" class="inline-form"><input id="manualLinkMemberId" placeholder="회원번호" required><input id="manualLinkMemberName" placeholder="이름" required><input id="manualLinkParentId" placeholder="상위 회원번호" required><button class="primary compact" type="submit">연결 추가</button></form><div id="manualLinkError" class="error"></div><div id="manualLinkList" class="fav-list"></div></details><div class="org-summary" id="orgSummary"></div><label>회원 검색<input id="orgSearch" type="search" placeholder="이름 또는 회원번호"></label><div class="depth-filter" id="depthFilter" hidden></div><div id="orgError" class="error"></div><section class="card member-sales-card member-sales-inline"><h2>선택 회원 매출 현황</h2><div id="memberDetailInline"><p class="help">회원 이름을 선택하세요.</p></div></section><div id="orgView"></div></section>`;
  $("orgReload").onclick = () => organizationDashboard(targetOwner);
  if (targetOwner)
    $("orgBack").onclick = () => organizationDashboard();
  try {
    const { data, error } = await supabase
      .from("nrc_sync_snapshots")
      .select("source_account_id,payload,collected_at")
      .eq("owner_id", targetOwner?.id || me.id)
      .eq("snapshot_type", "combined")
      .order("collected_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      $("orgCollected").textContent = "저장된 조직 데이터가 없습니다.";
      $("orgView").innerHTML =
        '<p class="help">수집 탭에서 먼저 JSON을 저장하세요.</p>';
      return;
    }
    const ownerId = targetOwner?.id || me.id;
    const rawPayload =
      typeof data.payload === "string"
        ? JSON.parse(data.payload)
        : data.payload;
    const manualLinks = await loadManualLinks(ownerId);
    const payload = mergeManualLinks(rawPayload, manualLinks);
    const renderManualLinks = () => {
      const box = $("manualLinkList");
      if (!box) return;
      box.innerHTML = manualLinks.length
        ? manualLinks
            .map(
              (link) =>
                `<span class="fav-chip">${safe(link.member_name)} (${safe(link.member_id)}) → ${safe(link.parent_id)}<i class="del" data-link-del="${safe(link.id)}">×</i></span>`,
            )
            .join("")
        : '<span class="help">등록된 수동 연결이 없습니다.</span>';
      box.querySelectorAll("[data-link-del]").forEach(
        (btn) =>
          (btn.onclick = async () => {
            await removeManualLink(btn.dataset.linkDel);
            organizationDashboard(targetOwner);
          }),
      );
    };
    renderManualLinks();
    $("manualLinkForm").onsubmit = async (event) => {
      event.preventDefault();
      $("manualLinkError").textContent = "";
      const memberId = $("manualLinkMemberId").value.trim(),
        memberName = $("manualLinkMemberName").value.trim(),
        parentId = $("manualLinkParentId").value.trim();
      if (!memberId || !memberName || !parentId) return;
      const { error: linkError } = await addManualLink(ownerId, {
        memberId,
        memberName,
        parentId,
      });
      if (linkError) {
        $("manualLinkError").textContent = friendlyError(linkError);
        return;
      }
      organizationDashboard(targetOwner);
    };
    const sales = new Map(
      (payload.members || []).map((item) => [String(item.userId), item]),
    );
    const rows = (payload.rstLst || []).map((item) => ({
      ...item,
      ...(sales.get(String(item.userId)) || {}),
    }));
    const byId = new Map(rows.map((item) => [String(item.userId), item]));
    const consumerByMember = payload.consumerByMember || {};
    const children = new Map();
    rows.forEach((item) => {
      const parent = String(item.ppId || "");
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(item);
    });
    const roots = rows.filter(
      (item) => !item.ppId || !byId.has(String(item.ppId)),
    );
    const maxDepth = Math.max(0, ...rows.map((item) => Number(item.lv) || 0));
    let currentView = "list",
      depth = "all",
      selected = rows[0] || null,
      focusedRoot = null,
      treeZoom = 1;
    $("orgCollected").textContent =
      `수집 ${new Date(data.collected_at).toLocaleString("ko-KR")} · NRC ${data.source_account_id || "-"}`;
    $("orgSummary").innerHTML =
      `<article><span>전체 회원</span><b>${rows.length.toLocaleString()}명</b></article><article><span>최대 단계</span><b>${maxDepth}단계</b></article><article><span>활동 회원</span><b>${rows.filter((item) => String(item.status) === "1" && !item.dormant).length.toLocaleString()}명</b></article>`;
    $("depthFilter").innerHTML =
      `<button class="active" data-depth="all">전체</button>${Array.from({ length: maxDepth + 1 }, (_, value) => `<button data-depth="${value}">${value}단계</button>`).join("")}`;
    const detail = (item) => {
      if (!item) return;
      selected = item;
      const parent = byId.get(String(item.ppId || "")),
        userId = String(item.userId || ""),
        consumer =
          consumerByMember[userId] ||
          Object.entries(consumerByMember).find(([memberCode]) => {
            const suffix = String(memberCode).replace(/\D/g, "");
            return suffix.length >= 4 && userId.endsWith(suffix);
          })?.[1] ||
          null,
        metrics = memberLineMetrics(item, consumer),
        detailTotal = metrics.total,
        detailKt = metrics.kt,
        detailLg = metrics.lg,
        lineSource = consumer
          ? "로그인 계정 회선 목록"
          : item.lineMetricsFound
            ? "회원 상세 응답"
            : "해당 회원 계정 수집 필요";
      $("memberDetailInline").innerHTML =
        `<table class="detail-table inline"><tbody><tr><th>성명</th><td>${safe(item.userName || "—")}</td><th>회원번호</th><td>${safe(maskNo(item.userId || "—"))}</td></tr><tr><th>현재직급</th><td>${safe(item.rankName || "회원")}</td><th>인증직급</th><td>${safe(item.rankMaxName || "회원")}</td></tr><tr><th>본인매출 NV</th><td>${number(item.ordPv)}</td><th>정산 적용 NV</th><td>${number(item.ordPv)}</td></tr><tr><th>대실적(실시간)</th><td>${number(item.maxPv)}</td><th>소실적(실시간)</th><td>${number(item.minPv)}</td></tr><tr><th>소비자 총회선</th><td>${detailTotal == null ? "해당 계정 수집 필요" : `${number(detailTotal)}회선`}</td><th>실회선</th><td>${metrics.real == null ? "미수집" : `${number(metrics.real)}회선`}</td></tr><tr><th>본인 매출 회선</th><td>${metrics.own == null ? "미수집" : `${number(metrics.own)}회선`}</td><th>정기배송 회선</th><td>${metrics.delivery == null ? "미수집" : `${number(metrics.delivery)}회선`}</td></tr><tr><th>KT / LG 회선</th><td>${detailKt == null || detailLg == null ? "회선 목록 미수집" : `${number(detailKt)} / ${number(detailLg)}`}</td><th>계보 단계</th><td>${Number(item.lv) || 0}단계</td></tr><tr><th>상위회원</th><td>${parent ? safe(parent.userName) : "—"}</td><th>활동 상태</th><td>${item.dormant ? "휴면" : String(item.status) === "1" ? "활동" : "비활동"}</td></tr><tr><th>가입일</th><td>${safe(item.regDate || "—")}</td><th>수집 기준</th><td>${lineSource}</td></tr></tbody></table><p class="detail-note">※ 총회선·실회선·본인 매출·정기배송은 회원 상세 조회 값입니다. KT/LG 구분은 수집한 회선 목록에 있는 회원만 표시합니다.</p>${metrics.needsCollectorUpdate ? `<p class="detail-note">회선 정보 갱신: <a href="${SYNC_DOWNLOAD}" target="_blank" rel="noopener">NRC Sync 새 버전</a>을 다시 실행한 뒤 매출받기를 눌러 주세요. 이전 자료의 확인되지 않은 0은 미수집으로 표시합니다.</p>` : ""}${item.userId !== String(me.member_no || "") ? `<div class="detail-actions"><button class="secondary compact" data-view-customers="${safe(item.userId)}" data-view-name="${safe(item.userName || "")}" type="button">이 사업자 고객 보기</button><button class="secondary compact" data-view-tree="${safe(item.userId)}" data-view-name="${safe(item.userName || "")}" type="button">이 사업자 계보 보기</button></div>` : ""}`;
      const resolveMemberProfile = async (memberNo) => {
        const { data: target } = await supabase
          .from("profiles")
          .select("id,name")
          .eq("member_no", memberNo)
          .maybeSingle();
        if (!target)
          $("orgError").textContent =
            "해당 회원의 앱 계정을 찾을 수 없습니다(가입 안 했거나 회원번호 불일치).";
        return target;
      };
      $("memberDetailInline")
        .querySelector("[data-view-customers]")
        ?.addEventListener("click", async (event) => {
          const button = event.currentTarget;
          const target = await resolveMemberProfile(
            button.dataset.viewCustomers,
          );
          if (!target) return;
          show("customers", {
            viewOwner: {
              id: target.id,
              name: target.name || button.dataset.viewName,
            },
          });
        });
      $("memberDetailInline")
        .querySelector("[data-view-tree]")
        ?.addEventListener("click", async (event) => {
          const button = event.currentTarget;
          const target = await resolveMemberProfile(button.dataset.viewTree);
          if (!target) return;
          organizationDashboard({
            id: target.id,
            name: target.name || button.dataset.viewName,
          });
        });
    };
    const bind = () =>
      document.querySelectorAll("[data-member]").forEach(
        (button) =>
          (button.onclick = () => {
            const item = byId.get(button.dataset.member);
            detail(item);
            if (button.hasAttribute("data-tree-focus")) {
              focusedRoot = item;
              $("orgSearch").value = "";
              render();
              return;
            }
            document
              .querySelectorAll("[data-member]")
              .forEach((node) =>
                node.classList.toggle(
                  "selected",
                  node.dataset.member === button.dataset.member,
                ),
              );
          }),
      );
    const branchTotal = (item) =>
      Number(item?.ordPv || 0) +
      Number(item?.maxPv || 0) +
      Number(item?.minPv || 0);
    const treeNode = (item, path = new Set()) => {
      if (path.has(String(item.userId))) return "";
      const next = new Set(path);
      next.add(String(item.userId));
      const descendants = (children.get(String(item.userId)) || [])
        .sort(
          (a, b) =>
            String(a.abPos || "").localeCompare(String(b.abPos || "")) ||
            String(a.userId).localeCompare(String(b.userId)),
        );
      const content = `<span class="sales-summary"><b>${safe(item.userName || "이름 없음")} <small>(${safe(maskNo(item.userId || "코드 없음"))}) (${safe(item.rankName || "회원")})</small>${item.manualLink ? ' <i class="manual-link-badge">수동 연결</i>' : ""}</b><span>대실적 : <strong>${number(item.maxPv)}</strong></span><span>소실적 : <strong>${number(item.minPv)}</strong></span></span>`;
      if (!descendants.length) {
        return `<li><button class="family-node family-leaf" data-member="${safe(item.userId)}" type="button">${content}</button></li>`;
      }
      return `<li><details class="family-branch"><summary class="family-node" data-member="${safe(item.userId)}">${content}</summary><ul>${descendants.map((child) => treeNode(child, next)).join("")}</ul></details></li>`;
    };
    const horizontalTreeNode = (item, path = new Set()) => {
      if (path.has(String(item.userId))) return "";
      const next = new Set(path);
      next.add(String(item.userId));
      const descendants = (children.get(String(item.userId)) || [])
          .sort(
            (a, b) =>
              String(a.abPos || "").localeCompare(String(b.abPos || "")) ||
              String(a.userId).localeCompare(String(b.userId)),
          ),
        sub1 = branchTotal(descendants[0]),
        sub2 = branchTotal(descendants[1]),
        content = `<b>${safe(item.userName || "이름 없음")}${item.manualLink ? ' <i class="manual-link-badge">수동</i>' : ""}</b><small>${safe(maskNo(item.userId))} · ${safe(item.rankName || "회원")} / ${safe(item.rankMaxName || "회원")}</small><span class="family-own">본인 NV <strong>${number(item.ordPv)}</strong></span><span class="family-sales"><em>서브1 실적<strong>${number(sub1)}</strong></em><em>서브2 실적<strong>${number(sub2)}</strong></em>${sub1 >= sub2 ? `<em>대실적<strong>${number(item.maxPv)}</strong></em><em>소실적<strong>${number(item.minPv)}</strong></em>` : `<em>소실적<strong>${number(item.minPv)}</strong></em><em>대실적<strong>${number(item.maxPv)}</strong></em>`}</span>`;
      return `<li><button class="family-node" data-member="${safe(item.userId)}" data-tree-focus type="button">${content}</button>${descendants.length ? `<ul>${descendants.map((child) => horizontalTreeNode(child, next)).join("")}</ul>` : ""}</li>`;
    };
    const render = () => {
      const query = $("orgSearch").value.trim().toLowerCase();
      if (currentView === "list" && !query) {
        $("orgView").innerHTML =
          `<div class="sales-tree"><ul>${roots.map((root) => treeNode(root)).join("")}</ul></div>`;
        bind();
        return;
      }
      if (currentView === "tree" && !query) {
        const displayRoots = focusedRoot ? [focusedRoot] : roots,
          parent = focusedRoot
            ? byId.get(String(focusedRoot.ppId || ""))
            : null;
        $("orgView").innerHTML =
          `<div class="tree-focus-bar"><span>기준: <b>${safe(focusedRoot?.userName || "전체 계보도")}</b></span><div>${focusedRoot ? '<button class="secondary compact" id="treeAll" type="button">전체 계보도</button>' : ""}${parent ? '<button class="secondary compact" id="treeUp" type="button">상위 회원으로</button>' : ""}<span class="tree-zoom-controls"><button class="secondary compact" id="treeZoomOut" type="button" aria-label="축소">−</button><button class="secondary compact" id="treeZoomReset" type="button">${Math.round(treeZoom * 100)}%</button><button class="secondary compact" id="treeZoomIn" type="button" aria-label="확대">＋</button></span><button class="secondary compact" id="treePrint" type="button">🖨 계보도 인쇄</button></div></div><p class="help">회원은 짧게 클릭하면 해당 회원 기준으로 바뀝니다. 빈 공간을 끌면 계보도가 이동하고, Shift + 마우스 휠(맥 트랙패드는 핀치)로 확대·축소합니다.</p><div class="family-tree pannable-tree"><div class="tree-stage" style="zoom:${treeZoom}"><ul>${displayRoots.map((root) => horizontalTreeNode(root)).join("")}</ul></div></div>`;
        if ($("treeAll"))
          $("treeAll").onclick = () => {
            focusedRoot = null;
            render();
          };
        if ($("treeUp"))
          $("treeUp").onclick = () => {
            focusedRoot = parent;
            detail(parent);
            render();
          };
        $("treePrint").onclick = () => {
          document.body.classList.add("printing-tree");
          window.print();
          setTimeout(
            () => document.body.classList.remove("printing-tree"),
            500,
          );
        };
        const setZoom = (value) => {
          treeZoom = Math.min(1.8, Math.max(0.5, value));
          const stage = document.querySelector(".tree-stage");
          if (stage) stage.style.zoom = treeZoom;
          $("treeZoomReset").textContent = `${Math.round(treeZoom * 100)}%`;
        };
        $("treeZoomOut").onclick = () => setZoom(treeZoom - 0.1);
        $("treeZoomIn").onclick = () => setZoom(treeZoom + 0.1);
        $("treeZoomReset").onclick = () => setZoom(1);
        bind();
        bindTreePan();
        return;
      }
      const filtered = rows.filter(
        (item) =>
          (depth === "all" || String(item.lv) === depth) &&
          (!query ||
            String(item.userName || "")
              .toLowerCase()
              .includes(query) ||
            String(item.userId || "").includes(query)),
      );
      $("orgView").innerHTML =
        `<div class="org-tree">${filtered.length ? filtered.map((item) => `<article class="org-member" style="--depth:${Math.min(Number(item.lv) || 0, 10)}"><div class="org-person"><span class="depth-badge">${Number(item.lv) || 0}</span><div><button class="member-name" data-member="${safe(item.userId)}" type="button">${safe(item.userName || "이름 없음")}</button><small>${safe(maskNo(item.userId))} · ${safe(item.rankName || "회원")} / ${safe(item.rankMaxName || "회원")}</small></div></div><div class="org-nv"><span>본인 NV<b>${number(item.ordPv)}</b></span><span>대실적<b>${number(item.maxPv)}</b></span><span>소실적<b>${number(item.minPv)}</b></span></div></article>`).join("") : '<p class="help">검색 결과가 없습니다.</p>'}</div>`;
      bind();
    };
    const bindTreePan = () => {
      const canvas = document.querySelector(".pannable-tree");
      if (!canvas) return;
      let active = false,
        moved = false,
        captured = false,
        startX = 0,
        startY = 0,
        scrollLeft = 0,
        scrollTop = 0;
      canvas.onpointerdown = (event) => {
        if (event.button !== 0) return;
        active = true;
        moved = false;
        startX = event.clientX;
        startY = event.clientY;
        scrollLeft = canvas.scrollLeft;
        scrollTop = canvas.scrollTop;
      };
      canvas.onpointermove = (event) => {
        if (!active) return;
        const dx = event.clientX - startX,
          dy = event.clientY - startY;
        if (Math.abs(dx) + Math.abs(dy) > 6 && !moved) {
          moved = true;
          captured = true;
          canvas.classList.add("dragging");
          canvas.setPointerCapture(event.pointerId);
        }
        if (!moved) return;
        canvas.scrollLeft = scrollLeft - dx;
        canvas.scrollTop = scrollTop - dy;
      };
      const stop = (event) => {
        active = false;
        canvas.classList.remove("dragging");
        if (captured && canvas.hasPointerCapture(event.pointerId))
          canvas.releasePointerCapture(event.pointerId);
        captured = false;
      };
      canvas.onpointerup = stop;
      canvas.onpointercancel = stop;
      canvas.addEventListener(
        "click",
        (event) => {
          if (!moved) return;
          event.preventDefault();
          event.stopPropagation();
          moved = false;
        },
        true,
      );
    };
    $("orgSearch").oninput = render;
    $("depthFilter")
      .querySelectorAll("button")
      .forEach(
        (button) =>
          (button.onclick = () => {
            depth = button.dataset.depth;
            $("depthFilter")
              .querySelectorAll("button")
              .forEach((item) =>
                item.classList.toggle("active", item === button),
              );
            render();
          }),
      );
    document.querySelectorAll(".view-tabs button").forEach(
      (button) =>
        (button.onclick = () => {
          currentView = button.dataset.view;
          document
            .querySelectorAll(".view-tabs button")
            .forEach((item) =>
              item.classList.toggle("active", item === button),
            );
          $("depthFilter").hidden = true;
          $("orgSearch").value = "";
          depth = "all";
          $("depthFilter")
            .querySelectorAll("button")
            .forEach((item) =>
              item.classList.toggle("active", item.dataset.depth === "all"),
            );
          render();
        }),
    );
    detail(selected);
    render();
  } catch (err) {
    $("orgCollected").textContent = "조직 데이터를 불러오지 못했습니다.";
    $("orgError").textContent = friendlyError(err);
  }
}
const LOCAL_SYNC = "http://127.0.0.1:5050";
const SYNC_DOWNLOAD =
  "https://raw.githubusercontent.com/prepaid1215/nr-manage/cacc710/v2/sync-client/installer/NRCSync.exe";
// 맥은 EXE 대신 터미널 한 줄로 설치한다(v2/sync-client/mac/install.sh). iPad도 Mac으로 보이므로 터치 기기는 뺀다.
const MAC_SYNC_INSTALL = "curl -fsSL https://raw.githubusercontent.com/prepaid1215/nr-manage/main/v2/sync-client/mac/install.sh | bash";
const MAC_SYNC_UNINSTALL = "curl -fsSL https://raw.githubusercontent.com/prepaid1215/nr-manage/main/v2/sync-client/mac/uninstall.sh | bash";
const isMacComputer = () => /Macintosh|Mac OS X/i.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1);
function setupMacSyncGuide() {
  const guide = $("macSyncGuide");
  if (!guide || !isMacComputer()) return;
  guide.hidden = false;
  // .secondary 등 display를 정하는 클래스가 hidden 속성을 덮을 수 있어 style로 숨긴다.
  for (const id of ["syncDownloadWin", "winSyncHelp"]) {
    const el = $(id);
    if (el) el.style.display = "none";
  }
  $("macSyncCopy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(MAC_SYNC_INSTALL);
      $("macSyncCopy").textContent = "복사했습니다";
    } catch {
      const range = document.createRange();
      range.selectNodeContents($("macSyncCommand"));
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      $("macSyncCopy").textContent = "선택했습니다 — ⌘C로 복사";
    }
  };
}
// 코디네이터 자동 전환: 평소 Render를 먼저 쓰고, 응답이 없으면 Railway로 붙는다.
// Render 무료 플랜은 잠들어 있으면 깨우는 데 시간이 걸리므로 /health 확인은 짧게 끊고,
// 그 요청 자체가 깨우기 신호가 된다. 실패하면 1분간 Railway를 쓰다가 Render를 다시 확인한다.
const CLOUD_SYNC_ENDPOINTS = window.nrcTestConfig?.cloudUrl
  ? [window.nrcTestConfig.cloudUrl]
  : ["https://nrc-sync-cloud-sg.onrender.com", "https://nr-manage-production.up.railway.app"];
let cloudSyncSelection = { url: null, expiresAt: 0, pending: null };
async function resolveCloudSync() {
  if (CLOUD_SYNC_ENDPOINTS.length === 1) return CLOUD_SYNC_ENDPOINTS[0];
  if (cloudSyncSelection.url && Date.now() < cloudSyncSelection.expiresAt)
    return cloudSyncSelection.url;
  if (cloudSyncSelection.pending) return cloudSyncSelection.pending;
  cloudSyncSelection.pending = (async () => {
    const [primary, fallback] = CLOUD_SYNC_ENDPOINTS;
    let healthy = false;
    try {
      const response = await fetch(`${primary}/health`, { signal: AbortSignal.timeout(4000) });
      const data = await response.json().catch(() => ({}));
      healthy = response.ok && data.ok === true && data.configured !== false;
    } catch { healthy = false; }
    cloudSyncSelection = {
      url: healthy ? primary : fallback,
      expiresAt: Date.now() + (healthy ? 5 * 60_000 : 60_000),
      pending: null,
    };
    return cloudSyncSelection.url;
  })();
  return cloudSyncSelection.pending;
}
function setupAdminToggle() {
  const heading = $("accountHeading");
  const wrap = $("adminToggleWrap");
  const button = $("adminToggle");
  const status = $("adminToggleStatus");
  let clicks = 0;
  let clickTimer = null;
  heading.onclick = () => {
    clicks += 1;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => (clicks = 0), 2000);
    if (clicks >= 5) {
      clicks = 0;
      wrap.hidden = !wrap.hidden;
      if (!wrap.hidden) refreshAdminToggleLabel();
    }
  };
  async function refreshAdminToggleLabel() {
    // supabase.rpc()는 .catch()가 없는 빌더라 await + try로 받는다(예전에는 "rpc(...).catch is not a function" 오류가 났다).
    let data = false;
    try {
      ({ data } = await supabase.rpc("is_app_admin"));
    } catch {
      data = false;
    }
    button.textContent = data ? "오류확인 모드 끄기" : "오류확인 모드 켜기";
  }
  button.onclick = async () => {
    status.hidden = false;
    status.textContent = "처리 중...";
    try {
      const { data, error } = await supabase.rpc("toggle_self_admin");
      if (error) throw error;
      button.textContent = data ? "오류확인 모드 끄기" : "오류확인 모드 켜기";
      status.textContent = data ? "오류확인 모드 켜짐" : "오류확인 모드 꺼짐";
      appAdmin = Boolean(data);
      nav();
    } catch (err) {
      status.textContent = friendlyError(err);
    }
  };
}
async function settings(initialView = "profile") {
  $("content").innerHTML =
    `<div class="view-tabs settings-tabs"><button class="active" data-settings-view="profile" type="button">내 정보</button><button data-settings-view="connection" type="button">수집 PC</button><button data-settings-view="collection" type="button">계정·수집</button><button data-settings-view="account" type="button">계정</button></div><section id="profileSettings" class="card"><div class="section-head"><div><h2>내 정보</h2><p class="help">이름을 바꾸면 화면 상단 인사말에도 바로 반영됩니다.</p></div></div><form id="profileForm"><div class="profile-form-grid"><label>이름<input id="profileName" required maxlength="40"></label><label>전화번호<input id="profilePhone" type="tel" inputmode="tel" placeholder="010-0000-0000"></label><label>이메일<input id="profileEmail" type="email" placeholder="name@example.com"></label><label>회원번호<input id="profileMemberNo" inputmode="numeric"></label><label>상호명<input id="profileBusiness" placeholder="예: 주하루"></label><label class="full">주소<input id="profileAddress"></label></div><button class="primary" id="saveProfile" type="submit">내 정보 저장</button><div id="profileStatus" class="connection-status" hidden></div><div id="profileError" class="error"></div></form></section><section id="connectionSettings" class="card" hidden><div class="section-head"><div><h2>수집 PC</h2><p class="help">여러 PC를 등록하면 켜져 있는 PC가 자동으로 수집 작업을 처리합니다. 연결 코드는 필요 없습니다.</p></div><div class="connection-actions"><button class="primary compact" id="autoRegisterPc" type="button">이 PC 자동 등록</button><a class="secondary compact" id="syncDownloadWin" href="${SYNC_DOWNLOAD}" target="_blank" rel="noopener">NRC Sync 받기</a><a class="primary compact" href="${LOCAL_SYNC}/setup" target="_blank" rel="noopener">수동 등록</a></div></div><div id="macSyncGuide" class="connection-status" hidden><b>맥(Mac)에 NRC Sync 설치</b><p class="help" style="margin:6px 0">① 런치패드에서 "터미널"을 열고 ② 아래 한 줄을 붙여 넣은 뒤 Enter를 누르세요. 처음에는 3~5분 걸리고, 끝나면 이 앱이 Chrome으로 열립니다. 그다음 위의 "수동 등록"을 눌러 이 맥의 이름과 관리 앱·NRC 계정을 저장하세요. 로그인하면 자동으로 켜지고 30분마다 스스로 업데이트합니다.</p><code id="macSyncCommand" style="display:block;white-space:pre-wrap;word-break:break-all;user-select:all;padding:8px;border-radius:8px;background:#fff;font-size:12px">${MAC_SYNC_INSTALL}</code><button class="secondary compact" id="macSyncCopy" type="button" style="width:auto">명령 복사</button><p class="help" style="margin:6px 0 0">처음 수집할 때 "키체인 접근" 창이 뜨면 맥 로그인 암호를 넣고 <b>항상 허용</b>을 눌러 주세요. Safari보다 Chrome을 권장합니다. 지우려면 같은 방법으로 <code>${MAC_SYNC_UNINSTALL}</code> 를 실행하세요.</p></div><p class="help" id="winSyncHelp">이 컴퓨터에 NRC Sync 프로그램이 없으면 먼저 "NRC Sync 받기"로 내려받아 한 번 실행해 두세요. 그다음 "수동 등록"을 눌러 열리는 화면에서 이 PC를 등록하세요(미리 '공유 PC 수집 승인'을 해둔 계정이어야 합니다).</p><p class="help">본인 PC 또는 관리자 권한으로 등록 해제·다시 등록할 수 있습니다. 해제된 PC는 수집이 차단되며, 기존 자료는 유지됩니다. 매출받기는 이 PC에 먼저 배정하고 15초 안에 응답이 없으면 다른 승인 PC로 넘깁니다. 자동 업데이트가 없던 기존 PC는 이번 버전을 한 번 받아 설치해 주세요. 이후에는 30분마다 새 버전을 확인하고, 수집 작업이 끝난 뒤 자동으로 업데이트합니다.</p><div id="autoRegisterStatus" class="connection-status" hidden></div><div id="nrcStatus" class="connection-status">등록된 PC 확인 중...</div><div id="deviceList" class="schedule-list"></div><div id="nrcError" class="error"></div></section><section id="accountSettings" class="card" hidden><h2 id="accountHeading">앱 계정</h2><p class="help" id="profileUsername"></p><button class="secondary" id="logout">로그아웃</button><div id="adminToggleWrap" hidden><button class="secondary" id="adminToggle" type="button"></button><div id="adminToggleStatus" class="connection-status" hidden></div></div></section>`;
  setupMacSyncGuide();
  const profile = await currentProfile();
  if (profile) {
    $("profileName").value = profile.name || "";
    $("profilePhone").value = profile.phone || "";
    $("profileEmail").value = profile.contact_email || "";
    $("profileMemberNo").value = profile.member_no || "";
    $("profileBusiness").value = profile.business_name || "";
    $("profileAddress").value = profile.address || "";
    $("profileUsername").textContent = profile.username
      ? `로그인 아이디: ${profile.username}`
      : "";
    if (profile.username === "wndudehsim") setupAdminToggle();
  }
  mountRecoverySettings($("accountSettings"));
  document.querySelectorAll("[data-settings-view]").forEach(
    (button) =>
      (button.onclick = () => {
        const view = button.dataset.settingsView;
        if (view === "collection") {
          collection();
          return;
        }
        document
          .querySelectorAll("[data-settings-view]")
          .forEach((item) => item.classList.toggle("active", item === button));
        $("profileSettings").hidden = view !== "profile";
        $("connectionSettings").hidden = view !== "connection";
        $("accountSettings").hidden = view !== "account";
        if (view === "connection") loadLocalStatus();
      }),
  );
  $("autoRegisterPc").onclick = async () => {
    const button = $("autoRegisterPc"),
      status = $("autoRegisterStatus");
    button.disabled = true;
    status.hidden = false;
    status.classList.remove("error");
    status.textContent = "등록하는 중...";
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw Error("로그인 세션이 없습니다. 다시 로그인해 주세요.");
      const response = await fetch(`${LOCAL_SYNC}/register-device-auto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accessToken: session.access_token,
          refreshToken: session.refresh_token,
          expiresIn: session.expires_in,
        }),
        // 주의: POST에 targetAddressSpace를 붙이면 Chrome이 본 요청을 보내지 않고(Failed to fetch) 연결 오류가 난다.
      }).catch(() => {
        throw Error(
          "NRC Sync 프로그램에 연결할 수 없습니다. 이 컴퓨터에 설치·실행 중인지 확인해 주세요.",
        );
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok)
        throw Error(data.message || "자동 등록에 실패했습니다.");
      status.textContent = `${data.device?.device_name || "이 PC"} 등록 완료`;
      await loadLocalStatus();
    } catch (err) {
      status.classList.add("error");
      status.textContent = friendlyError(err);
    } finally {
      button.disabled = false;
    }
  };
  $("profileForm").onsubmit = async (event) => {
    event.preventDefault();
    const name = $("profileName").value.trim();
    $("profileError").textContent = "";
    $("profileStatus").hidden = true;
    if (name.length < 2) {
      $("profileError").textContent = "이름은 두 글자 이상 입력하세요.";
      return;
    }
    const value = {
        name,
        phone: $("profilePhone").value.trim() || null,
        contact_email: $("profileEmail").value.trim() || null,
        member_no: $("profileMemberNo").value.trim() || null,
        business_name: $("profileBusiness").value.trim() || null,
        address: $("profileAddress").value.trim() || null,
        updated_at: new Date().toISOString(),
      },
      { data, error } = await supabase
        .from("profiles")
        .update(value)
        .eq("id", me.id)
        .select(
          "id,username,member_no,name,phone,contact_email,business_name,address,status",
        )
        .single();
    if (error) {
      $("profileError").textContent =
        /column|schema cache|phone|contact_email|business_name/i.test(
          error.message,
        )
          ? "Supabase에서 RUN_009_PROFILE_INFO.sql을 먼저 실행하세요."
          : error.message;
      return;
    }
    me = data;
    $("userName").textContent = `${data.name}님`;
    $("profileStatus").hidden = false;
    $("profileStatus").textContent = "내 정보를 저장했습니다.";
  };
  $("logout").onclick = async () => {
    await disableRechargePush().catch(console.warn);
    await supabase.auth.signOut({ scope: "local" });
    location.reload();
  };
  if (initialView !== "profile")
    document.querySelector(`[data-settings-view="${initialView}"]`)?.click();
}
async function collection() {
  $("content").innerHTML =
    `<div class="view-tabs settings-tabs"><button data-settings-jump="profile" type="button">내 정보</button><button data-settings-jump="connection" type="button">수집 PC</button><button class="active" type="button">계정·수집</button><button data-settings-jump="account" type="button">계정</button></div>${appAdmin ? '<section class="card" id="consumerAccountSettingsPanel"></section>' : ""}<section class="card"><div class="section-head"><div><h2>매출 수집용 NRC 계정</h2><p class="help">기존 매출·계보 수집에 사용할 NRC 계정을 저장합니다.</p></div><button class="secondary compact" id="cloudCredentialAddToggle" type="button" hidden>+ 계정 추가</button></div><div id="cloudCredentialList" class="schedule-list"></div><form id="cloudCredentialForm"><label>NRC 홈페이지 아이디<input id="cloudLoginId" autocomplete="off" required></label><label>NRC 홈페이지 비밀번호<input id="cloudPassword" type="password" autocomplete="new-password" required></label><button class="primary" id="cloudCredentialSave" type="submit">공유 PC 수집 승인·저장</button></form><div id="cloudCredentialStatus" class="connection-status">공유 수집 승인 상태 확인 중...</div><div id="cloudCredentialError" class="error"></div></section><section class="card"><h2>NRC 데이터 수집</h2><p class="help">승인된 PC 중 현재 켜져 있는 한 대가 계보·NV·소비자회선을 수집합니다. 모든 PC가 꺼져 있으면 요청은 대기합니다.</p><form id="collectForm"><label>수집할 NRC 계정<select id="nrcSourceAccount" required><option value="">승인 계정 확인 중...</option></select></label><button class="primary" id="nrcRun" type="submit">매출 데이터 받기</button></form><div id="nrcStatus" class="connection-status">수집 준비</div><div id="nrcError" class="error"></div></section><section class="card"><h2>전회차 다시 확인</h2><p class="help">지난 마감 주차의 본사 직급·회선을 승인 PC가 다시 확인해 마감 계산에 쓰는 값을 바로잡습니다. 마감 다음 날 오전 9시 이후, 최근 10주 안의 마감일만 고를 수 있고, 수집기 20261216 이상이 설치된 PC만 처리합니다. 모든 PC가 꺼져 있으면 대기합니다.</p><form id="reviewForm"><label>NRC 계정<select id="reviewAccount" required><option value="">승인 계정 확인 중...</option></select></label><label>마감일<select id="reviewDate" required></select></label><button class="primary" id="reviewRun" type="submit">전회차 다시 확인</button></form><div id="reviewStatus" class="connection-status"></div><div id="reviewError" class="error"></div></section><section class="card"><h2>공유 PC 자동수집 예약</h2><p class="help">지정 시간에 켜져 있는 승인 PC 한 대가 자동 수집합니다.</p><form id="scheduleForm"><label>예약 이름<input id="scheduleLabel" placeholder="예: 주하루 오전 수집" required></label><label>NRC 계정<select id="scheduleSourceAccount" required><option value="">승인 계정 확인 중...</option></select></label><label>반복 방식<select id="scheduleFrequency"><option value="daily">매일</option><option value="weekly">매주</option><option value="monthly">매월(특정 날짜)</option><option value="closing">마감일 마감값 (8·15·23·말일 자정 직후)</option><option value="review">마감 다음 날 09:00 · 본사 전회차 확인</option></select></label><p id="scheduleClosingHelp" class="help" hidden>마감일(8일·15일·23일·말일) 밤 매출이 끝난 뒤 자정 이후에 한 번 수집합니다. 그래서 실행은 마감 다음 날인 매월 9일·16일·24일·1일에 잡히고, 시간은 00:10을 권장합니다.</p><label id="scheduleWeekdayField" hidden>요일<select id="scheduleWeekday"><option value="0">일요일</option><option value="1">월요일</option><option value="2">화요일</option><option value="3">수요일</option><option value="4">목요일</option><option value="5">금요일</option><option value="6">토요일</option></select></label><label id="scheduleMonthDaysField" hidden>실행일<input id="scheduleMonthDays" placeholder="예: 8,15,23,말일"><small class="help">쉼표로 여러 날짜, "말일"은 매달 마지막 날</small></label><label>실행 시간<input id="scheduleTime" type="time" required></label><p id="scheduleTimeHelp" class="help" hidden></p><button class="primary" type="submit">자동수집 예약 저장</button></form><div class="schedule-defaults"><button id="scheduleDefaultsBtn" class="secondary" type="button">기록용 기본 예약 한 번에 만들기</button><small class="help">위에서 고른 NRC 계정에 매일 22:00, 마감 다음 날(1·9·16·24일) 00:10 수집과 09:00 본사 전회차 확인 예약을 만듭니다. 이미 있으면 건너뜁니다.</small></div><div id="scheduleList" class="schedule-list"></div><div id="scheduleError" class="error"></div></section><section class="card"><h2>최근 수집 요청</h2><div id="jobList" class="schedule-list"><p class="help">요청 내역을 불러오는 중...</p></div></section>`;
  $("cloudCredentialForm").onsubmit = saveCloudCredential;
  $("cloudCredentialAddToggle").onclick = () => {
    $("cloudCredentialForm").hidden = false;
    $("cloudCredentialAddToggle").hidden = true;
    $("cloudLoginId").focus();
  };
  $("collectForm").onsubmit = runCollection;
  $("reviewDate").innerHTML = reviewableClosingDates().map((day) => `<option value="${day}">${day} (${closingRound(day)}차)</option>`).join("");
  $("reviewForm").onsubmit = runClosingReview;
  $("scheduleForm").onsubmit = addSchedule;
  $("scheduleDefaultsBtn").onclick = addDefaultSchedules;
  $("scheduleFrequency").onchange = () => {
    const frequency = $("scheduleFrequency").value;
    $("scheduleWeekdayField").hidden = frequency !== "weekly";
    $("scheduleMonthDaysField").hidden = frequency !== "monthly";
    $("scheduleClosingHelp").hidden = frequency !== "closing";
    $("scheduleTime").readOnly = frequency === "review";
    if (frequency === "review") $("scheduleTime").value = "09:00";
    if (frequency === "closing" && !$("scheduleTime").value) $("scheduleTime").value = "00:10";
    updateScheduleTimeHelp();
  };
  $("scheduleTime").oninput = updateScheduleTimeHelp;
  document
    .querySelectorAll("[data-settings-jump]")
    .forEach(
      (button) =>
        (button.onclick = () => settings(button.dataset.settingsJump)),
    );
  const consumerSettings = $("consumerAccountSettingsPanel");
  if (consumerSettings) void mountConsumerAccounts(consumerSettings, cloudApi);
  await loadCloudCredential();
  await Promise.all([loadSavedNrc(), loadSchedules(), loadRecentJobs()]);
  const list = $("scheduleList");
  if (list) setTimeout(async function refreshCollectionStatus() {
    if (!list.isConnected) return;
    try {
      if (!document.hidden) await Promise.all([loadSchedules(true), loadRecentJobs()]);
    } finally {
      if (list.isConnected) setTimeout(refreshCollectionStatus, 30000);
    }
  }, 30000);
}
async function localApi(path, options = {}) {
  const token = localStorage.getItem("nrc-sync-token") || "";
  const headers = { ...(options.headers || {}), "X-NRC-Sync-Token": token };
  let response;
  try {
    response = await fetch(`${LOCAL_SYNC}${path}`, {
      ...options,
      headers,
      targetAddressSpace: "local",
    });
  } catch (error) {
    const connectionError = new Error(
      "NRC Sync에 연결할 수 없습니다. Chrome의 로컬 네트워크 접근 권한을 허용한 뒤 새로고침해 주세요.",
    );
    connectionError.code = "LOCAL_SYNC_UNREACHABLE";
    throw connectionError;
  }
  const data = await response.json();
  if (!response.ok || !data.ok) {
    const requestError = new Error(
      data.message || "로컬 동기화 프로그램 요청에 실패했습니다.",
    );
    requestError.status = response.status;
    throw requestError;
  }
  return data;
}
// 이름으로 내 산하 회원을 NRC에서 찾는다. 먼저 서버 대기열에 작업을 만들어 승인된 수집 PC가 대신 찾게 한다(요청한 사람 PC에
// NRC Sync가 없어도 된다). 처리할 수 있는 최신 수집기 PC가 없으면(NO_LOOKUP_PC) 아래 lookupMemberLocal로 되돌아간다.
async function lookupMemberOnPc(name, sourceAccountId = "", onProgress = () => {}) {
  return runQueuedLookup({
    request: () => cloudApi("/lookup/request", { method: "POST", body: JSON.stringify({ name, sourceAccountId }) }),
    status: (id) => cloudApi(`/lookup/status?id=${encodeURIComponent(id)}`),
    fallback: () => lookupMemberLocal(name, sourceAccountId),
    onProgress,
  });
}
// 내 계보도 "10단계 밖 하위 보기": 산하 회원 한 명을 기준으로 NRC 계보(10단계)와 매출을 서버 대기열(kind='subtree')로
// 가져온다. 수집기 20261213 이상만 처리하며, 이 PC 직접 호출로 되돌아가지 않는다(옛 NRC Sync에는 기능이 없다).
async function fetchSubtreeOnPc(member, sourceAccountId = "", onProgress = () => {}) {
  return runQueuedLookup({
    request: () => cloudApi("/lookup/request", {
      method: "POST",
      body: JSON.stringify({ kind: "subtree", userId: member.userId, rankCd: member.rankCd || "", name: member.userName || "", sourceAccountId }),
    }),
    status: (id) => cloudApi(`/lookup/status?id=${encodeURIComponent(id)}`),
    onProgress,
    maxMs: 600000,
  });
}
// 이 PC의 NRC Sync가 이름으로 내 산하 회원을 NRC에서 찾는다(10단계 밖 포함). 앱 로그인 토큰으로 호출자를 확인하고,
// NRC 계정은 매출 수집과 같이 서버에 승인된 계정을 PC가 서버에서 직접 받아 쓴다(비밀번호는 이 화면을 거치지 않는다).
// 주의: POST에 targetAddressSpace를 붙이면 Chrome이 요청을 보내지 않고 Failed to fetch가 되므로 붙이지 않는다.
async function lookupMemberLocal(name, sourceAccountId = "") {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw Error("앱 로그인 세션이 만료되었습니다. 다시 로그인해 주세요.");
  let response;
  try {
    response = await fetch(`${LOCAL_SYNC}/lookup/member`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessToken: session.access_token, name, sourceAccountId }),
    });
  } catch {
    throw Error("이 PC의 NRC Sync에 연결할 수 없습니다. NRC Sync가 실행 중인지 확인하고, Chrome의 로컬 네트워크 접근을 허용한 뒤 새로고침해 주세요.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw Error(data.message || "NRC에서 회원을 찾지 못했습니다.");
  return data;
}
async function cloudApi(path, options = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw Error("앱 로그인 세션이 만료되었습니다. 다시 로그인해 주세요.");
  const selected = await resolveCloudSync();
  const endpoints = [selected, ...CLOUD_SYNC_ENDPOINTS.filter((url) => url !== selected)];
  let response = null;
  for (const endpoint of endpoints) {
    try {
      response = await fetch(`${endpoint}${path}`, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          ...(options.headers || {}),
          Authorization: `Bearer ${session.access_token}`,
        },
      });
      break;
    } catch {
      // 네트워크 실패만 다음 코디네이터로 넘긴다. 서버가 응답한 오류는 중복 실행을 막기 위해 그대로 보여준다.
      cloudSyncSelection = { url: null, expiresAt: 0, pending: null };
    }
  }
  if (!response) throw Error("클라우드 수집기를 깨우는 중입니다. 잠시 후 다시 눌러 주세요.");
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    const apiError = new Error(data.message || "클라우드 수집기 요청에 실패했습니다.");
    apiError.code = data.code;
    apiError.status = response.status;
    throw apiError;
  }
  return data;
}
async function loadCloudCredential() {
  const status = $("cloudCredentialStatus");
  if (!status) return null;
  const error = $("cloudCredentialError");
  error.textContent = "";
  try {
    const data = await cloudApi("/credentials");
    const accounts = data.credentials || [];
    const list = $("cloudCredentialList");
    if (list)
      list.innerHTML = accounts.length
        ? accounts
            .map(
              (item) =>
                `<article class="schedule-item"><div><b>NRC ${safe(item.source_account_id)}</b><small>승인일시: ${safe(new Date(item.updated_at).toLocaleString("ko-KR"))}</small></div><button class="secondary schedule-delete" data-account="${safe(item.source_account_id)}" type="button">승인 취소</button></article>`,
            )
            .join("")
        : "";
    list?.querySelectorAll(".schedule-delete").forEach(
      (button) => (button.onclick = () => deleteCloudCredential(button.dataset.account)),
    );
    status.textContent = accounts.length
      ? `공유 PC 수집 승인 계정 ${accounts.length}개`
      : "NRC 아이디와 비밀번호를 저장하면 공유 PC 수집이 승인됩니다.";
    const addToggle = $("cloudCredentialAddToggle"),
      form = $("cloudCredentialForm");
    if (addToggle && form) {
      addToggle.hidden = accounts.length === 0;
      form.hidden = accounts.length > 0;
    }
    return data;
  } catch (err) {
    status.textContent = "클라우드 수집기 상태를 확인하지 못했습니다.";
    error.textContent = friendlyError(err);
    return null;
  }
}
async function saveCloudCredential(event) {
  event.preventDefault();
  const button = $("cloudCredentialSave"),
    status = $("cloudCredentialStatus"),
    error = $("cloudCredentialError"),
    loginId = $("cloudLoginId").value.trim(),
    password = $("cloudPassword").value;
  error.textContent = "";
  button.disabled = true;
  button.textContent = "암호화하여 저장 중...";
  try {
    await cloudApi("/credentials", {
      method: "POST",
      body: JSON.stringify({ loginId, password }),
    });
    status.textContent = `공유 PC 수집 승인 완료 · NRC ${loginId}`;
    $("cloudLoginId").value = "";
    $("cloudPassword").value = "";
    await loadCloudCredential();
    await loadSavedNrc();
  } catch (err) {
    error.textContent = friendlyError(err);
  } finally {
    button.disabled = false;
    button.textContent = "공유 PC 수집 승인·저장";
  }
}
async function deleteCloudCredential(sourceAccountId) {
  if (!confirm(`NRC ${sourceAccountId} 계정의 공유 수집 승인을 취소할까요?`)) return;
  const error = $("cloudCredentialError");
  error.textContent = "";
  try {
    await cloudApi(`/credentials?sourceAccountId=${encodeURIComponent(sourceAccountId)}`, {
      method: "DELETE",
    });
    $("cloudCredentialStatus").textContent = "승인을 취소했습니다.";
    await loadCloudCredential();
    await loadSavedNrc();
  } catch (err) {
    error.textContent = friendlyError(err);
  }
}
async function loadSyncDevices() {
  const columns = "id,device_name,source_account_id,status,last_seen_at,last_error,revoked_at,collector_version";
  // 삭제(숨김)한 PC는 목록에서 뺀다. hidden_at 칸이 아직 없는 DB에서는 칸 없이 다시 조회한다.
  let { data, error } = await supabase
    .from("nrc_sync_devices")
    .select(`${columns},hidden_at`)
    .order("last_seen_at", { ascending: false });
  if (error) {
    ({ data, error } = await supabase
      .from("nrc_sync_devices")
      .select(columns)
      .order("last_seen_at", { ascending: false }));
  }
  if (error) throw error;
  return (data || []).filter((device) => !device.hidden_at);
}
function isDeviceOnline(device) {
  if (device.revoked_at || !device.collector_version) return false;
  const age = Date.now() - new Date(device.last_seen_at).getTime();
  return age < 45000 && ["ONLINE", "BUSY"].includes(device.status);
}
async function preferredCollectionDevice() {
  const local = await fetch(`${LOCAL_SYNC}/health`, {
    signal: AbortSignal.timeout(1800), targetAddressSpace: "local",
  }).then((response) => response.ok ? response.json() : null).catch(() => null);
  return local?.ok && !local.deviceRevoked &&
    /^[0-9a-f-]{36}$/i.test(local.deviceId || "") ? local.deviceId : null;
}
async function enqueueCollection(sourceAccountId = null) {
  const preferredId = await preferredCollectionDevice();
  const cloud = await cloudApi("/credentials").catch(() => null);
  const cloudAccounts = (cloud?.credentials || []).map(
    (item) => item.source_account_id,
  );
  const devices = await loadSyncDevices().catch(() => []);
  const online = devices.filter(
    (device) =>
      isDeviceOnline(device) &&
      (!sourceAccountId || device.source_account_id === sourceAccountId),
  );
  const selectedAccount = sourceAccountId || cloudAccounts[0] || online[0]?.source_account_id;
  const useCloud = Boolean(selectedAccount && cloudAccounts.includes(selectedAccount));
  if (!useCloud && !online.length)
    throw Error(
      sourceAccountId
        ? `${sourceAccountId} 계정의 공유 수집 승인을 먼저 저장해 주세요.`
        : "NRC 계정의 공유 PC 수집 승인을 먼저 저장해 주세요.",
    );
  const { data, error } = await supabase
    .from("nrc_sync_jobs")
    .insert({
      owner_id: me.id,
      source_account_id: selectedAccount,
      status: "QUEUED",
      target_device_id: preferredId,
      preferred_until: preferredId ? new Date(Date.now() + 15000).toISOString() : null,
      message: useCloud
        ? preferredId ? "이 PC에 우선 배정 중 · 응답이 없으면 다른 승인 PC로 전환합니다." : "수집 가능한 승인 PC 배정 대기 중..."
        : "온라인 PC의 작업 수신 대기 중...",
    })
    .select("id,status,message")
    .single();
  if (error) throw error;
  if (useCloud) await cloudApi("/wake", { method: "POST" });
  return data;
}
async function waitForCollectionJob(jobId, onProgress) {
  const startedAt = Date.now();
  // 등록한 회원이 많으면 한 명씩 읽느라 20분 넘게 걸릴 수 있어 30분까지 기다린다.
  for (let index = 0; index < 900; index++) {
    const { data, error } = await supabase
      .from("nrc_sync_jobs")
      .select("status,message,error")
      .eq("id", jobId)
      .single();
    if (error) throw error;
    const minutes = Math.floor((Date.now() - startedAt) / 60000);
    onProgress?.(`${data.message || "수집 진행 중..."}${minutes >= 1 ? ` · ${minutes}분 경과` : ""}`);
    if (data.status === "SUCCESS") return data;
    if (["ERROR", "CANCELLED"].includes(data.status))
      throw Error(data.error || data.message || "수집에 실패했습니다.");
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const pending = Error("아직 수집 중입니다. 정상 진행 중이니 이 화면을 닫거나 다른 탭에 다녀오셔도 됩니다. 수집 PC가 켜져 있으면 끝까지 처리합니다.");
  pending.isPending = true;
  throw pending;
}
const jobColumns = "id,source_account_id,status,message,error,requested_at,started_at,completed_at,scheduled_slots,snapshot:nrc_sync_snapshots!snapshot_id(collected_at)";
const collectionTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function timeLabel(time) { return collectionTime.format(new Date(time)); }
function jobDetails(job, scheduleId) {
  if (!job) return "";
  const states = { QUEUED: "PC 대기 중", CLAIMED: "PC 배정됨", RUNNING: "수집 중", SUCCESS: "완료", ERROR: "실패", CANCELLED: "취소" };
  const slots = (job.scheduled_slots || []).filter(slot => !scheduleId || slot.schedule_id === scheduleId)
    .sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
  const scheduled = slots.length > 1
    ? `<details><summary>예약 ${slots.length}회 · 수집 요청 1건</summary>${slots.map(slot => `<small>${safe(slot.label)} · ${timeLabel(slot.at)}</small>`).join("")}</details>`
    : slots.length ? `<small>예약 ${timeLabel(slots[0].at)}</small>` : "";
  const collected = job.snapshot?.collected_at;
  const stamp = collected ? `실제 수집 ${timeLabel(collected)}`
    : job.completed_at ? `종료 ${timeLabel(job.completed_at)}`
    : job.started_at ? `시작 ${timeLabel(job.started_at)}` : `요청 ${timeLabel(job.requested_at)}`;
  const reason = job.error ? `<small class="error">${safe(job.error)}</small>` : "";
  return `${scheduled}<small>${safe(states[job.status] || job.status)} · ${stamp}</small>${reason}`;
}
async function loadRecentJobs() {
  const list = $("jobList");
  if (!list) return;
  const { data, error } = await supabase
    .from("nrc_sync_jobs")
    .select(jobColumns)
    .order("requested_at", { ascending: false })
    .limit(10);
  if (error) {
    delete list.dataset.rendered;
    list.innerHTML = `<p class="error">${safe(friendlyError(error))}</p>`;
    return;
  }
  const expanded = new Set(Array.from(list.querySelectorAll("details[open]"), details => details.closest("article").dataset.job));
  const html = data.length
    ? data
        .map(
          (job) =>
            `<article class="schedule-item" data-job="${safe(job.id)}"><div><b>${safe(job.source_account_id || "NRC 수집")}</b>${jobDetails(job)}</div></article>`,
        )
        .join("")
    : '<p class="help">아직 수집 요청이 없습니다.</p>';
  if (list.dataset.rendered === html) return;
  list.innerHTML = html;
  list.dataset.rendered = html;
  for (const details of list.querySelectorAll("details")) {
    details.open = expanded.has(details.closest("article").dataset.job);
  }
}
async function runHomeCollection() {
  const button = $("homeCollect"),
    status = $("homeCollectStatus"),
    errorBox = $("homeCollectError");
  errorBox.textContent = "";
  status.hidden = false;
  status.textContent = "매출 데이터 수집을 시작합니다...";
  button.disabled = true;
  button.textContent = "수집 중...";
  try {
    const job = await enqueueCollection();
    await waitForCollectionJob(job.id, (message) => {
      status.textContent = message;
    });
    status.textContent = "매출·계보·소비자회선 수집 완료";
    await home();
  } catch (error) {
    if (error.isPending) {
      status.textContent = friendlyError(error);
      errorBox.textContent = "";
    } else {
      errorBox.textContent = friendlyError(error);
    }
  } finally {
    button.disabled = false;
    button.textContent = "매출받기";
  }
}
let lastSharedDevicesError = "";
let lastSharedDevicesSummary = null;
let lastCloudWorkerOnline = false;
async function loadSharedDevices() {
  lastSharedDevicesSummary = null;
  lastCloudWorkerOnline = false;
  try {
    const data = await cloudApi("/devices");
    lastSharedDevicesError = "";
    if (data.summary) {
      lastSharedDevicesSummary = data.summary;
    }
    lastCloudWorkerOnline = Boolean(data.cloudWorker?.online);
    return data.devices || [];
  } catch (err) {
    lastSharedDevicesError = friendlyError(err);
    console.warn("공유 PC 상태 조회 실패:", err);
    return loadSyncDevices();
  }
}
function setHeroPcBadge(online, cloudWorkerOnline = false) {
  const badge = $("heroPcBadge");
  if (!badge) return;
  const available = online || cloudWorkerOnline;
  badge.classList.toggle("offline", !available);
  const label = cloudWorkerOnline
    ? online ? "수집 PC·클라우드 온라인" : "클라우드 수집기 온라인"
    : online ? "수집 PC 온라인" : "수집 PC 오프라인";
  badge.innerHTML = `<span class="dot"></span>${label}`;
}
async function loadHomePcStatus() {
  const box = $("homePcStatus");
  if (!box) return;
  try {
    const devices = await loadSharedDevices();
    if (lastSharedDevicesSummary) {
      const { total, online } = lastSharedDevicesSummary;
      setHeroPcBadge(Boolean(online), lastCloudWorkerOnline);
      box.innerHTML = online || lastCloudWorkerOnline
        ? `<span class="device-dot online"></span><span>${online ? `공유 수집 PC 온라인 ${online}대` : "공유 수집 PC 오프라인"}${lastCloudWorkerOnline ? " · 클라우드 수집기 온라인" : " · 지금 수집 가능"}</span>`
        : total
          ? `<span class="device-dot offline"></span><span>공유 수집 PC가 모두 오프라인입니다 · 요청은 대기 후 처리됩니다</span>`
          : `<span class="device-dot offline"></span><span>등록된 수집 PC가 없습니다</span>`;
      return;
    }
    const online = devices.filter(isDeviceOnline);
    setHeroPcBadge(online.length > 0, lastCloudWorkerOnline);
    box.innerHTML = online.length || lastCloudWorkerOnline
      ? `<span class="device-dot online"></span><span>${online.length ? `공유 수집 PC 온라인 ${online.length}대` : "공유 수집 PC 오프라인"}${lastCloudWorkerOnline ? " · 클라우드 수집기 온라인" : " · 지금 수집 가능"}</span>`
      : devices.length
        ? `<span class="device-dot offline"></span><span>공유 수집 PC가 모두 오프라인입니다 · 요청은 대기 후 처리됩니다</span>`
        : `<span class="device-dot offline"></span><span>등록된 수집 PC가 없습니다</span>`;
  } catch {
    setHeroPcBadge(false);
    box.innerHTML = `<span class="device-dot offline"></span><span>수집 PC 상태를 확인하지 못했습니다</span>`;
  }
}
async function loadLocalStatus() {
  const box = $("nrcStatus");
  if (!box) return;
  try {
    const devices = await loadSharedDevices();
    const list = $("deviceList");
    const nrcErrorBox = $("nrcError");
    if (lastSharedDevicesSummary) {
      const { total, online } = lastSharedDevicesSummary;
      box.textContent = `${total ? `공유 수집 PC ${total}대 · 현재 온라인 ${online}대` : "등록된 공유 수집 PC가 없습니다"}${lastCloudWorkerOnline ? " · 클라우드 수집기 온라인" : ""}`;
    }
    const online = devices.filter(isDeviceOnline);
    if (!lastSharedDevicesSummary) box.textContent = devices.length
      ? `공유 수집 PC ${devices.length}대 · 현재 온라인 ${online.length}대${lastCloudWorkerOnline ? " · 클라우드 수집기 온라인" : ""}`
      : `등록된 공유 수집 PC가 없습니다${lastCloudWorkerOnline ? " · 클라우드 수집기 온라인" : " · ‘이 PC 등록’을 눌러 최초 설정해 주세요."}`;
    if (list)
      list.innerHTML = `${lastCloudWorkerOnline ? '<article class="schedule-item"><div><b>클라우드 수집기</b><small>온라인 · 승인된 클라우드 수집 작업 처리</small><small>공유 PC 등록 목록과 별도로 동작합니다.</small></div></article>' : ""}${devices.length
        ? devices
            .map(
              (device) =>
                `<article class="schedule-item"><div><b>${safe(device.device_name)}</b><small>${device.revoked_at ? "등록 해제됨 · 수집 차단" : !device.collector_version ? "업데이트 필요 · 수집 대기" : isDeviceOnline(device) ? "온라인 · 수집 가능" : "오프라인"}</small><small>최근 확인: ${safe(new Date(device.last_seen_at).toLocaleString("ko-KR"))}</small><small>${device.collector_version ? `버전: ${safe(device.collector_version)}` : "구버전 · NRC Sync 업데이트 필요"}</small></div><button class="secondary compact" data-device-registration="${safe(device.id)}" data-device-name="${safe(device.device_name)}" data-enable="${Boolean(device.revoked_at)}" type="button">${device.revoked_at ? "다시 등록" : "등록 해제"}</button>${isDeviceOnline(device) ? "" : `<button class="secondary compact" data-device-delete="${safe(device.id)}" data-device-name="${safe(device.device_name)}" type="button">삭제</button>`}</article>`,
            )
            .join("")
        : lastCloudWorkerOnline ? "" : '<p class="help">관리할 수 있는 본인 PC가 없습니다. 관리자는 전체 PC를 관리할 수 있습니다.</p>'}`;
    list?.querySelectorAll("[data-device-registration]").forEach((button) => {
      button.onclick = () => setDeviceRegistration(button);
    });
    list?.querySelectorAll("[data-device-delete]").forEach((button) => {
      button.onclick = () => deleteDevice(button);
    });
    // 이 컴퓨터의 NRC Sync가 직접 알려 주는 상태(재등록 필요, 자동 업데이트 실패)를 함께 보여 준다.
    const local = await fetch(`${LOCAL_SYNC}/health`, {
      signal: AbortSignal.timeout(1800), targetAddressSpace: "local",
    }).then((response) => (response.ok ? response.json() : null)).catch(() => null);
    const notes = [];
    if (lastSharedDevicesError) notes.push(`(진단) 공유 PC 상태 조회 실패: ${lastSharedDevicesError}`);
    if (local?.needsReregister)
      notes.push(
        "이 PC의 로그인 세션이 끊겨 수집 작업을 받지 못하고 있습니다. 이 PC의 NRC Sync 설정 화면(주소창에 http://127.0.0.1:5050/setup)에서 앱 아이디·비밀번호로 다시 등록해 주세요.",
      );
    const lastUpdate = local?.update?.lastResult;
    if (
      lastUpdate && ["rolled_back", "restore_failed"].includes(lastUpdate.status) &&
      Date.now() / 1000 - (lastUpdate.failedAt || 0) < 7 * 86400
    )
      notes.push(
        `이 PC의 자동 업데이트가 실패해 이전 버전을 쓰고 있습니다${lastUpdate.reason ? ` (원인: ${lastUpdate.reason})` : ""}.`,
      );
    nrcErrorBox.classList.add("error");
    nrcErrorBox.textContent = notes.join(" ");
  } catch (err) {
    box.textContent = "수집 PC 정보를 불러오지 못했습니다.";
    $("nrcError").textContent = /nrc_sync_devices|schema cache/i.test(err.message)
      ? "Supabase에서 RUN_013_MULTI_PC_SYNC_QUEUE.sql을 먼저 실행해 주세요."
      : friendlyError(err);
  }
}
async function deleteDevice(button) {
  const name = button.dataset.deviceName || "이 PC";
  if (!confirm(`${name}를 목록에서 삭제할까요? 수집이 차단된 상태로 기록만 남고 목록에서 사라집니다. 기존 수집 자료는 유지됩니다. 다시 쓰려면 그 PC에서 '수동 등록'을 해야 합니다.`)) return;
  button.disabled = true;
  try {
    await cloudApi(`/devices/${encodeURIComponent(button.dataset.deviceDelete)}`, { method: "DELETE" });
    const status = $("autoRegisterStatus");
    status.hidden = false;
    status.classList.remove("error");
    status.textContent = `${name} 삭제 완료`;
    await loadLocalStatus();
  } catch (err) {
    $("nrcError").textContent = friendlyError(err);
    button.disabled = false;
  }
}
async function setDeviceRegistration(button) {
  const enabled = button.dataset.enable === "true";
  const name = button.dataset.deviceName || "이 PC";
  if (!confirm(enabled ? `${name}를 다시 등록하고 수집을 허용할까요?` :
    `${name}의 등록을 해제할까요? 실행 중인 수집 요청은 취소되고, 다시 등록할 때까지 수집이 차단됩니다. 기존 수집 자료는 유지됩니다.`)) return;
  button.disabled = true;
  try {
    await cloudApi(`/devices/${encodeURIComponent(button.dataset.deviceRegistration)}/registration`, {
      method: enabled ? "POST" : "DELETE",
    });
    const status = $("autoRegisterStatus");
    status.hidden = false;
    status.classList.remove("error");
    status.textContent = enabled ? `${name} 다시 등록 완료` : `${name} 등록 해제 완료`;
    await loadLocalStatus();
  } catch (err) {
    $("nrcError").textContent = friendlyError(err);
  } finally {
    button.disabled = false;
  }
}
async function runCollection(e) {
  e.preventDefault();
  const button = $("nrcRun"),
    error = $("nrcError"),
    loginId = $("nrcSourceAccount").value;
  error.textContent = "";
  $("nrcStatus").textContent = "수집 가능한 승인 PC를 찾는 중...";
  button.disabled = true;
  button.textContent = "승인 PC 수집 중...";
  try {
    const job = await enqueueCollection(loginId);
    await waitForCollectionJob(job.id, (message) => {
      $("nrcStatus").textContent = message;
    });
    $("nrcStatus").textContent = "계보·NV·소비자회선 수집 완료";
    await loadRecentJobs();
  } catch (err) {
    if (err.isPending) {
      $("nrcStatus").textContent = friendlyError(err);
      error.textContent = "";
      await loadRecentJobs();
    } else {
      error.textContent = friendlyError(err);
    }
  } finally {
    button.disabled = false;
    button.textContent = "매출 데이터 받기";
  }
}
async function runClosingReview(e) {
  e.preventDefault();
  const button = $("reviewRun"), error = $("reviewError"), status = $("reviewStatus");
  const account = $("reviewAccount").value, day = $("reviewDate").value;
  error.textContent = "";
  status.textContent = "요청을 보내는 중...";
  button.disabled = true;
  try {
    const { data: jobId, error: rpcError } = await supabase.rpc("request_closing_review", { p_account: account, p_closing: day });
    if (rpcError) throw rpcError;
    await cloudApi("/wake", { method: "POST" }).catch(() => null);
    status.textContent = `${day} 전회차 확인을 요청했습니다. 승인 PC가 가져가면 진행됩니다.`;
    await waitForCollectionJob(jobId, (message) => { status.textContent = message; });
    status.textContent = `${day} 전회차 확인 완료. 마감 > 월 마감매출을 다시 열어 직급을 확인하세요. 이미 저장한 직급 칸은 바뀌지 않으니 직접 고쳐 주세요.`;
    await loadRecentJobs();
  } catch (err) {
    if (err.isPending) status.textContent = friendlyError(err);
    else { status.textContent = ""; error.textContent = friendlyError(err); }
  } finally {
    button.disabled = false;
  }
}
async function loadSavedNrc() {
  try {
    let [cloud, devices] = await Promise.all([
      cloudApi("/credentials").catch(() => null),
      loadSyncDevices().catch(() => []),
    ]);
    if (!cloud) {
      // 클라우드 수집기가 잠들어 있다가 방금 깨어난 경우를 대비해 한 번 더 시도
      await new Promise((resolve) => setTimeout(resolve, 3000));
      cloud = await cloudApi("/credentials").catch(() => null);
    }
    const select = $("nrcSourceAccount");
    if (!select) return;
    const accounts = [
      ...new Set([
        ...(cloud?.credentials || []).map((item) => item.source_account_id),
        ...devices.map((item) => item.source_account_id),
      ]),
    ];
    select.innerHTML = accounts.length
      ? accounts.map((account) => `<option value="${safe(account)}">${safe(account)}</option>`).join("")
      : '<option value="">등록된 NRC 계정 없음</option>';
    $("nrcRun").disabled = !accounts.length;
    const reviewSelect = $("reviewAccount");
    if (reviewSelect) {
      reviewSelect.innerHTML = select.innerHTML;
      $("reviewRun").disabled = !accounts.length;
    }
    const scheduleSelect = $("scheduleSourceAccount");
    if (scheduleSelect)
      scheduleSelect.innerHTML = accounts.length
        ? accounts.map((account) => `<option value="${safe(account)}">${safe(account)}</option>`).join("")
        : '<option value="">등록된 NRC 계정 없음</option>';
  } catch (err) {
    $("nrcError").textContent = friendlyError(err);
  }
}
const icon = (paths) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const safe = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const WEEKDAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
function updateScheduleTimeHelp() {
  const box = $("scheduleTimeHelp");
  if (!box) return;
  const note = scheduleTimeNote($("scheduleFrequency").value, $("scheduleTime").value);
  box.hidden = !note.text;
  box.textContent = note.text;
  box.classList.toggle("schedule-warn", note.warn);
}
function scheduleFrequencyLabel(item) {
  if (item.verify_previous_week) return "마감 다음 날 본사 전회차 확인";
  if (item.frequency === "weekly")
    return `매주 ${WEEKDAY_NAMES[item.weekday] || "?"}요일`;
  if (item.frequency === "monthly") {
    const days = (item.month_days || [])
      .map((day) => (day === -1 ? "말일" : `${day}일`))
      .join(", ");
    const isClosingSet = [1, 9, 16, 24].every((day) => (item.month_days || []).includes(day)) && (item.month_days || []).length === 4;
    if (isClosingSet) return "마감일 직후(9·16·24·1일)";
    return `매월 ${days || "(날짜 미지정)"}`;
  }
  return "매일";
}
function parseMonthDays(text) {
  return [
    ...new Set(
      String(text || "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => (part === "말일" ? -1 : Number(part)))
        .filter((value) => Number.isInteger(value) && value !== 0 && value >= -1 && value <= 31),
    ),
  ];
}
function scheduleTiming(item) {
  const next = item.enabled && item.nrc_next_run ? `<small>다음 예약 ${timeLabel(item.nrc_next_run)}</small>` : "";
  return next + jobDetails(item.last_job, item.id);
}
async function loadSchedules(refreshOnly = false) {
  const list = $("scheduleList");
  if (!list) return;
  const toggleVersion = scheduleToggleVersion;
  try {
    const { data, error } = await supabase
      .from("nrc_sync_schedules")
      .select(
        `id,label,source_account_id,run_time,enabled,last_enqueued_on,frequency,weekday,month_days,verify_previous_week,nrc_next_run,last_job:nrc_sync_jobs!last_job_id(${jobColumns})`,
      )
      .order("run_time");
    if (error) throw error;
    if (!list.isConnected) return;
    if (refreshOnly) {
      if (toggleVersion !== scheduleToggleVersion) return;
      for (const item of data) {
        const article = list.querySelector(`[data-schedule="${item.id}"]`);
        const timing = article?.querySelector(".schedule-timing");
        const toggle = article?.querySelector(".schedule-toggle");
        if (!timing || !toggle || toggle.disabled) continue;
        const cached = scheduleCache.find(row => row.id === item.id);
        if (cached) Object.assign(cached, item);
        displayScheduleState(article, item);
      }
      return;
    }
    scheduleCache = data;
    list.innerHTML = data.length
      ? data
          .map(
            (item) =>
              `<article class="schedule-item" data-schedule="${safe(item.id)}">
                <div>
                  <b>${safe(item.label)}</b>
                  <small>${safe(item.source_account_id)} · ${safe(scheduleFrequencyLabel(item))} ${safe(String(item.run_time).slice(0,5))}</small>
                  <small><strong class="schedule-state" aria-live="polite"></strong></small>
                  <div class="schedule-timing"></div>
                </div>
                <div class="schedule-actions">
                  <button class="secondary schedule-toggle" type="button"></button>
                  <button class="secondary schedule-edit" data-id="${safe(item.id)}" type="button">수정</button>
                  <button class="secondary schedule-delete" data-id="${safe(item.id)}" type="button">삭제</button>
                </div>
              </article>`,
          )
          .join("")
      : '<p class="help">등록된 자동수집 예약이 없습니다.</p>';
    list.querySelectorAll("[data-schedule]").forEach((article, index) => bindScheduleToggle(article, data[index]));
    list
      .querySelectorAll(".schedule-edit")
      .forEach((button) => (button.onclick = () => startEditSchedule(button.dataset.id)));
    list
      .querySelectorAll(".schedule-delete")
      .forEach(
        (button) => (button.onclick = () => deleteSchedule(button.dataset.id)),
      );
  } catch (err) {
    if (refreshOnly || !list.isConnected) return;
    list.innerHTML = "";
    $("scheduleError").textContent = friendlyError(err);
  }
}
function displayScheduleState(article, item) {
  const button = article.querySelector(".schedule-toggle");
  const status = article.querySelector(".schedule-state");
  status.textContent = item.enabled ? "예약 켜짐" : "예약 꺼짐";
  status.classList.toggle("enabled", item.enabled);
  button.textContent = item.enabled ? "예약 끄기" : "예약 켜기";
  const timing = article.querySelector(".schedule-timing");
  const html = scheduleTiming(item);
  if (timing.dataset.rendered !== html) {
    const wasExpanded = timing.querySelector("details")?.open;
    timing.innerHTML = html;
    timing.dataset.rendered = html;
    const details = timing.querySelector("details");
    if (details && wasExpanded) details.open = true;
  }
}
function bindScheduleToggle(article, item) {
  const button = article.querySelector(".schedule-toggle");
  const errorBox = $("scheduleError");
  displayScheduleState(article, item);
  button.onclick = async () => {
    button.disabled = true;
    scheduleToggleVersion++;
    errorBox.textContent = "";
    try {
      const { data, error } = await supabase.from("nrc_sync_schedules")
        .update({ enabled: !item.enabled, updated_at: new Date().toISOString() })
        .eq("owner_id", me.id)
        .eq("id", item.id)
        .select("enabled,nrc_next_run")
        .single();
      if (error) throw error;
      Object.assign(item, data);
      displayScheduleState(article, item);
    } catch (err) {
      errorBox.textContent = friendlyError(err, "예약 상태를 저장하지 못했습니다.");
    } finally {
      scheduleToggleVersion++;
      button.disabled = false;
    }
  };
}
async function addSchedule(e) {
  e.preventDefault();
  const error = $("scheduleError");
  error.textContent = "";
  const chosen = $("scheduleFrequency").value;
  // 마감일 마감값: 마감 다음 날(9·16·24일, 말일 다음인 1일) 자정 직후에 한 번 수집한다.
  const isClosing = chosen === "closing" || chosen === "review";
  const frequency = isClosing ? "monthly" : chosen;
  const monthDays = isClosing ? [1, 9, 16, 24] : frequency === "monthly" ? parseMonthDays($("scheduleMonthDays").value) : [];
  if (frequency === "monthly" && !monthDays.length) {
    error.textContent = "매월 실행일을 하나 이상 입력하세요 (예: 8,15,23,말일).";
    return;
  }
  try {
    const { error: saveError } = await supabase
      .from("nrc_sync_schedules")
      .insert({
        owner_id: me.id,
        label: $("scheduleLabel").value.trim(),
        verify_previous_week: chosen === "review",
        source_account_id: $("scheduleSourceAccount").value,
        run_time: $("scheduleTime").value,
        timezone: "Asia/Seoul",
        frequency,
        weekday: frequency === "weekly" ? Number($("scheduleWeekday").value) : null,
        month_days: monthDays,
      });
    if (saveError) throw saveError;
    e.target.reset();
    $("scheduleTime").readOnly = false;
    $("scheduleWeekdayField").hidden = true;
    $("scheduleMonthDaysField").hidden = true;
    $("scheduleClosingHelp").hidden = true;
    updateScheduleTimeHelp();
    await loadSchedules();
  } catch (err) {
    error.textContent = friendlyError(err);
  }
}
// 기록용 기본 예약(매일 22:00, 마감 다음 날 00:10, 09:00 본사 확인) 중 없는 것만 만든다. 오류 객체 또는 null을 돌려준다.
async function insertRecordSchedules(existing, accountId) {
  const missing = missingRecordSchedules(existing, accountId);
  if (!missing.length) return null;
  const pausedClosing = existing.some(row =>
    row.source_account_id === accountId && scheduleKind(row) === "closing" && !row.enabled);
  const { error } = await supabase.from("nrc_sync_schedules").insert(
    missing.map((spec) => ({
      owner_id: me.id,
      label: spec.label,
      source_account_id: accountId,
      run_time: spec.run_time,
      timezone: "Asia/Seoul",
      frequency: spec.frequency,
      verify_previous_week: spec.kind === "review",
      enabled: spec.kind !== "review" || !pausedClosing,
      weekday: spec.weekday,
      month_days: spec.month_days,
    })),
  );
  return error || null;
}

// 기록 탭 "기록 설정" 카드(record-setup.js)가 쓰는 도구. 기록용 기본 예약 확인·생성, 마지막 수집 시각,
// [기록 받기] = 빠진 예약 만들기 → 지금 수집(진행 중인 수집이 있으면 그것을 기다림) → 최초 기록 요청.
async function readMySchedules() {
  const { data, error } = await supabase
    .from("nrc_sync_schedules")
    .select("source_account_id,run_time,enabled,frequency,month_days,verify_previous_week")
    .eq("owner_id", me.id);
  if (error) throw error;
  return data || [];
}
const recordTools = {
  async accounts() {
    const cloud = await cloudApi("/credentials");
    return [...new Set((cloud?.credentials || []).map((item) => item.source_account_id).filter(Boolean))];
  },
  async missingSchedules(account) {
    return missingRecordSchedules(await readMySchedules(), account);
  },
  async ensureSchedules(account) {
    const saveError = await insertRecordSchedules(await readMySchedules(), account);
    if (saveError) throw saveError;
  },
  async lastCollected(account) {
    const { data } = await supabase
      .from("nrc_sync_snapshots")
      .select("collected_at")
      .eq("owner_id", me.id)
      .eq("source_account_id", account)
      .eq("snapshot_type", "combined")
      .order("collected_at", { ascending: false })
      .limit(1);
    return data?.[0]?.collected_at || null;
  },
  async collect(account, onStatus = () => {}) {
    onStatus("자동 기록 예약을 확인하는 중...");
    await recordTools.ensureSchedules(account);
    const { data: running } = await supabase
      .from("nrc_sync_jobs")
      .select("id")
      .eq("owner_id", me.id)
      .eq("source_account_id", account)
      .in("status", ["QUEUED", "CLAIMED", "RUNNING"])
      .order("requested_at", { ascending: false })
      .limit(1);
    onStatus(running?.[0] ? "이미 진행 중인 수집을 기다리는 중..." : "수집을 요청하는 중...");
    const job = running?.[0] || await enqueueCollection(account);
    await waitForCollectionJob(job.id, onStatus);
    // 기록이 하나도 없는 계정이면 방금 수집한 값으로 최초 기록을 만든다. 공식 기록이 있으면 서버가 아무것도 하지 않는다.
    const { error } = await supabase.rpc("request_initial_nrc_metrics", { p_account: account });
    if (error) console.warn("최초 기록 요청 실패", error);
  },
};
async function addDefaultSchedules() {
  const error = $("scheduleError");
  error.textContent = "";
  const accountId = $("scheduleSourceAccount").value;
  if (!accountId) {
    error.textContent = "예약할 NRC 계정을 먼저 선택하세요.";
    return;
  }
  const button = $("scheduleDefaultsBtn");
  button.disabled = true;
  try {
    const { data, error: readError } = await supabase
      .from("nrc_sync_schedules")
      .select("source_account_id,run_time,enabled,frequency,month_days,verify_previous_week");
    if (readError) throw readError;
    const missing = missingRecordSchedules(data || [], accountId);
    if (!missing.length) {
      error.textContent = "기록용 예약이 이미 모두 있습니다.";
      return;
    }
    const saveError = await insertRecordSchedules(data || [], accountId);
    if (saveError) throw saveError;
    await loadSchedules();
  } catch (err) {
    error.textContent = friendlyError(err);
  } finally {
    button.disabled = false;
  }
}
let scheduleCache = [];
let scheduleToggleVersion = 0;
function startEditSchedule(scheduleId) {
  const item = scheduleCache.find((row) => row.id === scheduleId);
  const article = $("scheduleList")?.querySelector(`[data-schedule="${scheduleId}"]`);
  if (!item || !article) return;
  const kind = scheduleKind(item);
  article.innerHTML = `<form class="schedule-edit-form" style="display:grid;gap:8px;width:100%"><label>예약 이름<input name="label" required value="${safe(item.label)}"></label><label>실행 시간<input name="time" type="time" required value="${safe(String(item.run_time).slice(0, 5))}"></label><small class="help">${safe(item.source_account_id)} · ${safe(scheduleFrequencyLabel(item))} (반복 방식은 바꿀 수 없습니다. 바꾸려면 삭제 후 새로 만드세요)</small><p class="help schedule-edit-help" hidden></p><div style="display:flex;gap:8px"><button class="primary" type="submit">저장</button><button class="secondary" type="button" data-cancel>취소</button></div></form>`;
  const form = article.querySelector("form");
  if (item.verify_previous_week) form.elements.time.readOnly = true;
  const help = form.querySelector(".schedule-edit-help");
  const updateHelp = () => {
    const note = scheduleTimeNote(kind, form.elements.time.value);
    help.hidden = !note.text;
    help.textContent = note.text;
    help.classList.toggle("schedule-warn", note.warn);
  };
  form.elements.time.oninput = updateHelp;
  updateHelp();
  form.querySelector("[data-cancel]").onclick = () => loadSchedules();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const error = $("scheduleError");
    error.textContent = "";
    try {
      const { error: saveError } = await supabase
        .from("nrc_sync_schedules")
        .update({ label: form.elements.label.value.trim(), run_time: form.elements.time.value })
        .eq("id", scheduleId);
      if (saveError) throw saveError;
      await loadSchedules();
    } catch (err) {
      error.textContent = friendlyError(err);
    }
  };
  form.elements.label.focus();
}
async function deleteSchedule(scheduleId) {
  if (!confirm("이 자동수집 예약을 삭제할까요?")) return;
  try {
    const { error } = await supabase
      .from("nrc_sync_schedules")
      .delete()
      .eq("id", scheduleId);
    if (error) throw error;
    await loadSchedules();
  } catch (err) {
    $("scheduleError").textContent = friendlyError(err);
  }
}
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  $("authDescription").textContent = signup
    ? "가입 정보와 계정을 찾을 때 사용할 복구 퀴즈를 등록하세요."
    : "아이디와 비밀번호로 로그인하세요.";
  $("authSubmit").textContent = signup ? "회원가입" : "로그인";
  $("authModeBtn").textContent = signup
    ? "이미 계정이 있나요? 로그인"
    : "처음이신가요? 회원가입";
  $("loginPassword").autocomplete = signup
    ? "new-password"
    : "current-password";
  document.querySelectorAll(".signup-only").forEach((label) => {
    label.hidden = !signup;
    label.querySelector("input,select").required = signup;
  });
  document.querySelector(".recovery-links").hidden = signup;
}
async function start() {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw Error("로그인 세션을 만들지 못했습니다.");
  if (await enforcePasswordChange(() => setAuthMode("login"))) return false;
  const username = session.user.user_metadata?.username || "사용자";
  const profile = await currentProfile().catch(() => null);
  me = profile || { id: session.user.id, name: username, status: "ACTIVE" };
  setTelemetryUser(me.id);
  appAdmin = await isAppAdmin();
  if (!trackingInstalled) {
    installInteractionTracking();
    trackingInstalled = true;
  }
  $("loginView").hidden = true;
  $("appView").hidden = false;
  $("userName").textContent = `${me.name || username}님`;
  nav();
  const startPage = new URL(location.href).searchParams.get("page");
  await show(["customers", "records"].includes(startPage) ? startPage : "home");
  $("loginPassword").value = "";
  return true;
}
installRecoveryUi();
setAuthMode("login");
$("authModeBtn").onclick = () =>
  setAuthMode(authMode === "login" ? "signup" : "login");
$("loginForm").onsubmit = async (e) => {
  e.preventDefault();
  const errorBox = $("loginError"),
    submit = $("authSubmit"),
    username = $("loginUsername").value.trim(),
    password = $("loginPassword").value;
  errorBox.textContent = "";
  submit.disabled = true;
  submit.textContent = authMode === "signup" ? "가입 중..." : "로그인 중...";
  setRememberLogin($("rememberLogin").checked);
  try {
    let quizWarning = null;
    if (authMode === "signup") {
      const quiz = signupQuiz();
      try {
        const result = await signUp({
          username,
          password,
          name: $("signupName").value,
          memberNo: $("signupMemberNo").value,
        });
        if (!result.session) await signIn({ username, password });
      } catch (err) {
        if (/already registered/i.test(err.cause?.message || err.message))
          await signIn({ username, password });
        else throw err;
      }
      quizWarning = await saveSignupQuiz(quiz, password);
    } else await signIn({ username, password });
    const started = await start();
    if (started && quizWarning) {
      await settings("account");
      $("quizState").textContent = quizWarning;
    }
  } catch (err) {
    errorBox.textContent = friendlyError(err, "로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  } finally {
    submit.disabled = false;
    submit.textContent = authMode === "signup" ? "회원가입" : "로그인";
  }
};
$("refreshBtn").onclick = () => show("home");
$("themeToggle").onclick = () => {
  applyTheme(!document.body.classList.contains("dark"));
  try { localStorage.setItem("nrc-charcoal-theme", document.body.classList.contains("dark") ? "dark" : "light"); } catch {}
};
function applyTheme(dark) {
  document.body.classList.toggle("dark", dark);
  $("themeToggle").setAttribute("aria-pressed", String(dark));
  $("themeToggle").setAttribute("aria-label", dark ? "라이트 모드 켜기" : "다크 모드 켜기");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#121212" : "#1d1d1f");
}
try { applyTheme(localStorage.getItem("nrc-charcoal-theme") === "dark"); } catch {}
if (!supabase) {
  $("loginView").hidden = false;
  $("loginError").textContent = "Supabase publishable key 설정이 필요합니다.";
} else {
  supabase.auth.getSession().then(({ data }) => {
    if (data.session) start().catch(() => ($("loginView").hidden = false));
    else $("loginView").hidden = false;
  });
}
