// 기록 탭 위의 "기록 설정" 카드: 기록할 NRC 계정, 자동 기록 예약 상태, 마지막 수집 시각과 [기록 받기] 버튼.
// [기록 받기]는 빠진 기록용 기본 예약을 만들고 지금 수집한 뒤 표를 다시 그린다. 기록이 하나도 없는 계정이면
// 서버가 그 수집값으로 최초 기록을 만든다(migrations/20261213040000_initial_records.sql).
// tools는 app.js의 recordTools(accounts, missingSchedules, ensureSchedules, lastCollected, collect)다.

const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ACCOUNT_KEY = "nrc.records.setupAccount";
const HIDDEN_KEY = "nrc.records.setupHidden"; // 숨기기: 제목 줄(마지막 수집·[기록 받기]·[펼치기])만 남긴다.

function stamp(iso) {
  if (!iso) return "없음";
  const date = new Date(iso);
  const now = new Date();
  const time = date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" });
  const day = date.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", timeZone: "Asia/Seoul" });
  const today = now.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", timeZone: "Asia/Seoul" });
  return day === today ? `오늘 ${time}` : `${day} ${time}`;
}

export async function recordSetupCard(host, tools, { onDone, openCollection } = {}) {
  let hidden = false;
  try { hidden = localStorage.getItem(HIDDEN_KEY) === "1"; } catch {}
  host.innerHTML = '<div class="rs-head"><h2>기록 설정 <small class="help" id="rsMini"></small></h2><div class="rs-actions" id="rsActions"></div><button class="secondary compact" id="rsToggle" type="button"></button></div><div id="rsMore"><p class="help" style="margin:4px 0 8px">[기록 받기]를 누르면 지금 수집해서 오늘 값을 바로 보여 주고, 빠진 자동 기록 예약(매일 22:00 · 마감 다음 날 00:10 · 09:00 본사 확인)도 함께 만듭니다.</p><div id="rsBody"><p class="help">승인된 NRC 계정을 확인하는 중...</p></div></div>';
  const live = () => host.isConnected;
  const body = host.querySelector("#rsBody");
  const toggle = host.querySelector("#rsToggle");
  const applyHidden = () => {
    host.querySelector("#rsMore").hidden = hidden;
    host.classList.toggle("rs-folded", hidden);
    toggle.textContent = hidden ? "펼치기" : "숨기기";
  };
  toggle.onclick = () => {
    hidden = !hidden;
    try { localStorage.setItem(HIDDEN_KEY, hidden ? "1" : "0"); } catch {}
    applyHidden();
  };
  applyHidden();

  let accounts = [];
  try {
    accounts = await tools.accounts();
  } catch (error) {
    if (live()) body.innerHTML = `<p class="error">계정을 불러오지 못했습니다: ${safe(error?.message || error)}</p>`;
    return;
  }
  if (!live()) return;
  if (!accounts.length) {
    hidden = false; // 계정이 없으면 안내가 보여야 하므로 숨기지 않는다.
    applyHidden();
    body.innerHTML = '<p class="help">기록할 NRC 계정이 아직 없습니다. 설정 &gt; 수집에서 NRC 아이디를 "공유 PC 수집 승인"으로 저장하면 여기서 바로 기록을 받을 수 있습니다.</p><button class="secondary compact" id="rsGoSettings" type="button">설정 &gt; 수집으로 가기</button>';
    host.querySelector("#rsGoSettings").onclick = () => openCollection?.();
    return;
  }

  let saved = "";
  try { saved = localStorage.getItem(ACCOUNT_KEY) || ""; } catch {}
  const first = accounts.includes(saved) ? saved : accounts[0];
  body.innerHTML = `<div class="rc-controls"><label>NRC 계정<select id="rsAccount">${accounts.map((a) => `<option value="${safe(a)}"${a === first ? " selected" : ""}>${safe(a)}</option>`).join("")}</select></label></div><p class="help" id="rsSchedule">예약 확인 중...</p><p class="help" id="rsLast"></p>`;
  host.insertAdjacentHTML("beforeend", '<div class="connection-status" id="rsStatus" hidden></div><div class="error" id="rsError"></div>');
  host.querySelector("#rsActions").innerHTML = '<button class="primary compact" id="rsRun" type="button">기록 받기</button>';
  const el = (id) => host.querySelector(`#${id}`);
  const select = el("rsAccount");
  const button = el("rsRun");

  const refresh = async () => {
    const account = select.value;
    el("rsSchedule").textContent = "예약 확인 중...";
    try {
      const [missing, last] = await Promise.all([tools.missingSchedules(account), tools.lastCollected(account)]);
      if (!live() || select.value !== account) return;
      el("rsSchedule").innerHTML = missing.length
        ? `자동 기록 예약 중 <b>${missing.map((spec) => safe(spec.label)).join(", ")}</b>이(가) 없습니다. [기록 받기]를 누르면 함께 만듭니다. <button class="secondary compact" id="rsMake" type="button">예약만 만들기</button>`
        : "자동 기록 예약: 매일 22:00 · 마감 다음 날 00:10 · 09:00 본사 확인 모두 있음";
      el("rsLast").textContent = `마지막 수집: ${stamp(last)}`;
      el("rsMini").textContent = `· ${accounts.length > 1 ? `${account} · ` : ""}마지막 수집 ${stamp(last)}${missing.length ? " · 예약 빠짐" : ""}`;
      const make = el("rsMake");
      if (make) make.onclick = async () => {
        make.disabled = true;
        el("rsError").textContent = "";
        try {
          await tools.ensureSchedules(account);
          await refresh();
        } catch (error) {
          el("rsError").textContent = `예약을 만들지 못했습니다: ${error?.message || error}`;
          make.disabled = false;
        }
      };
    } catch (error) {
      if (live()) el("rsSchedule").textContent = `예약 상태를 확인하지 못했습니다: ${error?.message || error}`;
    }
  };

  select.onchange = () => {
    try { localStorage.setItem(ACCOUNT_KEY, select.value); } catch {}
    refresh();
  };

  button.onclick = async () => {
    const account = select.value;
    button.disabled = true;
    select.disabled = true;
    el("rsError").textContent = "";
    const status = el("rsStatus");
    status.hidden = false;
    status.textContent = "기록 받기를 준비하는 중...";
    try {
      await tools.collect(account, (text) => { if (live()) status.textContent = text; });
      if (!live()) return;
      status.textContent = "기록을 받았습니다. 표를 새로 불러옵니다...";
      await onDone?.();
    } catch (error) {
      if (!live()) return;
      if (error?.isPending) status.textContent = `${error.message} 수집이 끝나면 이 탭을 다시 열어 주세요.`;
      else {
        status.hidden = true;
        el("rsError").textContent = `기록을 받지 못했습니다: ${error?.message || error}`;
      }
    } finally {
      if (live()) {
        button.disabled = false;
        select.disabled = false;
        refresh();
      }
    }
  };

  refresh();
}
