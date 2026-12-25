import { supabase } from "./supabase.js?v=20260829-34";

const cloudUrl = window.nrcTestConfig ? "" : "https://nrc-sync-cloud-sg.onrender.com";
const accountKey = userId => `nrc-recharge-account:${userId}`;

async function readyRechargeWorker() {
  const workers = navigator.serviceWorker;
  const existing = await workers.getRegistration("./");
  const installLatest = workers.register("./sw.js", { updateViaCache: "none" });
  if (existing?.active?.state === "activated") {
    installLatest.catch(() => {});
    return existing;
  }

  await installLatest;
  let timeout;
  try {
    return await Promise.race([
      workers.ready,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error("알림을 준비하지 못했습니다. 앱을 다시 열어 주세요.")), 12000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function legacyAccount(userId) {
  try { return JSON.parse(localStorage.getItem(accountKey(userId))) || {}; }
  catch { return {}; }
}

function removeLegacyAccount(userId) {
  try { localStorage.removeItem(accountKey(userId)); } catch {}
}

const accountFields = ["bank", "number", "holder"];
const accountDetails = (values) => Object.fromEntries(
  accountFields.map((field) => [field, typeof values[field] === "string" ? values[field].trim() : ""]),
);
const validAccount = ({ bank, number, holder }) =>
  [bank, number, holder].every(value => value.length > 0 && value.length <= 40) &&
  /^[0-9 -]+$/.test(number) && /[0-9]/.test(number);

export async function loadRechargeAccount(userId) {
  if (!userId) return null;
  const read = () => supabase.from("recharge_accounts").select("bank,number,holder")
    .eq("owner_id", userId).maybeSingle();
  let { data, error } = await read();
  if (error) throw error;
  if (!data) {
    const local = accountDetails(legacyAccount(userId));
    if (!validAccount(local)) return null;
    // Another device may already have saved or cleared the account.
    const imported = await supabase.from("recharge_accounts").upsert(
      { owner_id: userId, ...local }, { onConflict: "owner_id", ignoreDuplicates: true },
    );
    if (imported.error) throw imported.error;
    ({ data, error } = await read());
    if (error) throw error;
  }
  if (data) removeLegacyAccount(userId);
  return data?.bank ? data : null;
}

export function rechargeSmsMessage(date, account) {
  const { bank, number, holder } = account || {};
  const lines = [
    "안녕하세요. 앤텔레콤입니다.",
    "선불폰 요금 충전 안내드립니다.",
    `충전 예정일은 ${date}입니다. 이용이 끊기지 않도록 예정일까지 충전 부탁드립니다.`,
  ];
  if (bank && number && holder) lines.push("", `입금 계좌 ${bank} ${number}`, `예금주 ${holder}`);
  lines.push("", "이미 충전하셨다면 이 문자는 확인만 부탁드립니다. 감사합니다.");
  return lines.join("\n");
}

export async function disableRechargePush() {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration("./");
  const subscription = await registration?.pushManager?.getSubscription();
  if (!subscription) return;
  await subscription.unsubscribe();
  const { error } = await supabase.from("recharge_push_devices").delete().eq("endpoint", subscription.endpoint);
  if (error) throw error;
}

export function mountRechargeTools(anchor, userId, cycleDays, showSuccess) {
  anchor.insertAdjacentHTML("beforeend", `<details class="panel secondary recharge-tools" open>
    <summary>충전 알림 설정</summary>
    <div class="settingsgrid">
      <form class="settingscard">
        <h3>충전 입금 계좌</h3>
        <p class="muted">등록한 계좌는 충전 안내 문자에 자동으로 입력됩니다.</p>
        <div class="fields">
          <label>은행명<input name="bank" list="rechargeBanks" maxlength="40" placeholder="은행 선택 또는 입력"></label>
          <datalist id="rechargeBanks"><option>국민은행</option><option>신한은행</option><option>우리은행</option><option>하나은행</option><option>농협은행</option><option>카카오뱅크</option><option>토스뱅크</option></datalist>
          <label>계좌번호<input name="number" inputmode="numeric" maxlength="40" placeholder="계좌번호 입력"></label>
          <label>예금주<input name="holder" maxlength="40" placeholder="예금주 입력"></label>
        </div>
        <div class="settingsfooter"><span class="muted" aria-live="polite" data-account-status>계좌 정보를 불러오는 중입니다.</span><button type="submit" class="primary">계좌 저장</button></div>
      </form>
      <section class="settingscard">
        <div class="flex between"><h3>내 충전 알림</h3><label class="muted switch-label"><input type="checkbox" role="switch" data-allow><span>알림 받기</span></label></div>
        <p class="muted">충전 예정일 전에 내 기기로 알림을 받습니다.</p>
        <div class="flex between recharge-day-heading"><strong id="rechargeLeadLabel">알림 받을 날짜</strong><span class="muted">복수 선택 가능</span></div>
        <div class="daygrid" role="group" aria-labelledby="rechargeLeadLabel">
          ${[3, 2, 1].map(day => `<label class="day"><input type="checkbox" class="sr-only" value="${day}" data-lead><span class="day-marker" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m5 10 3 3 7-7"/></svg></span><b>D-${day}</b><span>충전일 ${day}일 전</span></label>`).join("")}
        </div>
        <div class="settingsfooter">
          <button type="button" data-test>테스트 알림</button>
          <button type="button" data-enable class="primary">설정 저장</button>
        </div>
        <p class="muted" aria-live="polite" data-push-status></p>
      </section>
    </div>
  </details>`);
  const tools = anchor.lastElementChild;
  const form = tools.querySelector("form");
  const status = tools.querySelector("[data-push-status]");
  const enable = tools.querySelector("[data-enable]");
  const allow = tools.querySelector("[data-allow]");
  const test = tools.querySelector("[data-test]");
  const leadControls = [...tools.querySelectorAll("[data-lead]")];
  const leadKey = 'nrc-recharge-lead-days:' + userId;
  try {
    const stored = JSON.parse(localStorage.getItem(leadKey)) || [3];
    for (const input of leadControls) input.checked = stored.includes(Number(input.value));
  } catch {}
  const selectedDays = () => leadControls.filter(input => input.checked).map(input => Number(input.value));
  for (const input of leadControls) {
    const day = input.closest(".day");
    day.classList.toggle("selected", input.checked);
    input.onchange = () => {
      day.classList.toggle("selected", input.checked);
      day.classList.remove("motion-in", "motion-out");
      requestAnimationFrame(() => day.classList.add(input.checked ? "motion-in" : "motion-out"));
      status.textContent = "변경 사항을 적용하려면 푸시 설정을 저장해 주세요.";
    };
  }
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const accountFeedback = form.querySelector("[data-account-status]");
  const accountButton = form.querySelector('button[type="submit"]');
  const setAccountBusy = (busy) => {
    for (const field of accountFields) form.elements[field].disabled = busy;
    accountButton.disabled = busy;
  };
  const accountHint = "같은 계정으로 로그인한 기기에서 사용할 수 있습니다.";
  const initialLoad = async () => {
    setAccountBusy(true);
    try {
      const account = await loadRechargeAccount(userId);
      for (const field of accountFields) form.elements[field].value = account?.[field] || "";
      accountFeedback.textContent = accountHint;
    } catch {
      const local = accountDetails(legacyAccount(userId));
      for (const field of accountFields) form.elements[field].value = local[field];
      accountFeedback.textContent = "계정의 계좌 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
    } finally {
      setAccountBusy(false);
    }
  };
  void initialLoad();
  form.onsubmit = async event => {
    event.preventDefault();
    const values = accountDetails(Object.fromEntries(new FormData(form)));
    const count = Object.values(values).filter(Boolean).length;
    if (count > 0 && count < 3) {
      accountFeedback.textContent = "은행명, 계좌번호, 예금주를 모두 입력해 주세요.";
      return;
    }
    if (count && !validAccount(values)) {
      accountFeedback.textContent = "각 항목은 40자 이내로 입력해 주세요. 계좌번호에는 숫자와 하이픈을 사용할 수 있습니다.";
      return;
    }
    setAccountBusy(true);
    try {
      // Keep a cleared row so stale browser data cannot restore a deleted account.
      const details = count ? values : { bank: null, number: null, holder: null };
      const { error } = await supabase.from("recharge_accounts").upsert(
        { owner_id: userId, ...details }, { onConflict: "owner_id" },
      );
      if (error) throw error;
      removeLegacyAccount(userId);
      accountFeedback.textContent = count ? accountHint : "계정에 저장된 입금 계좌를 지웠습니다.";
      if (tools.isConnected) showSuccess?.(
        count ? "계좌 저장이 완료되었습니다." : "계좌 삭제가 완료되었습니다.",
        accountFeedback.textContent,
      );
    } catch {
      accountFeedback.textContent = "계정에 변경 사항을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
    } finally {
      setAccountBusy(false);
    }
  };
  if (!supported) {
    enable.disabled = allow.disabled = test.disabled = true;
    status.textContent = "푸시를 지원하는 브라우저에서 열어 주세요. 아이폰은 홈 화면에 추가한 앱에서 설정할 수 있습니다.";
    return;
  }
  let changed = false;
  allow.onchange = () => {
    changed = true;
    status.textContent = "변경 사항을 적용하려면 푸시 설정을 저장해 주세요.";
  };
  navigator.serviceWorker.getRegistration("./")
    .then(registration => registration?.pushManager?.getSubscription())
    .then(subscription => { if (!changed) allow.checked = !!subscription; })
    .catch(() => {});
  async function save(subscription, leadDays) {
    const { endpoint, keys } = subscription.toJSON();
    const { error } = await supabase.from("recharge_push_devices").upsert({
      endpoint, owner_id: userId, p256dh: keys.p256dh, auth_secret: keys.auth, cycle_days: cycleDays(), ...(leadDays ? { lead_days: leadDays } : {}),
    }, { onConflict: "endpoint" });
    if (error) throw error;
  }
  enable.onclick = async () => {
    enable.disabled = allow.disabled = test.disabled = true;
    const leadDays = selectedDays();
    if (allow.checked && !leadDays.length) {
      status.textContent = "푸시 받을 날짜를 하나 이상 선택해 주세요.";
      enable.disabled = allow.disabled = test.disabled = false;
      return;
    }
    let created;
    try {
      if (!allow.checked) {
        await disableRechargePush();
        status.textContent = "이 기기의 푸시를 껐습니다.";
        if (tools.isConnected) showSuccess?.("설정이 완료되었습니다.", status.textContent);
        return;
      }
      if (await Notification.requestPermission() !== "granted") throw Error("휴대폰 알림 권한을 허용해 주세요.");
      const result = await fetch(`${cloudUrl}/recharge-push/key`, { signal: AbortSignal.timeout(30000) });
      if (!result.ok) throw Error("푸시 발송 서버가 아직 준비되지 않았습니다.");
      const { publicKey } = await result.json();
      const registration = await readyRechargeWorker();
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        created = subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      }
      await save(subscription, leadDays);
      localStorage.setItem(leadKey, JSON.stringify(leadDays));
      status.textContent = "푸시 날짜를 저장했습니다. " + leadDays.map(day => "D-" + day).join(", ");
      if (tools.isConnected) showSuccess?.("설정이 완료되었습니다.", status.textContent);
    } catch (error) {
      await created?.unsubscribe().catch(() => {});
      status.textContent = error instanceof Error ? error.message : "푸시 등록에 실패했습니다. 잠시 후 다시 시도해 주세요.";
    } finally { enable.disabled = allow.disabled = test.disabled = false; }
  };
  test.onclick = async () => {
    enable.disabled = allow.disabled = test.disabled = true;
    try {
      status.textContent = "테스트 푸시를 보내는 중입니다.";
      const registration = await readyRechargeWorker();
      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) throw Error("이 기기의 푸시를 먼저 켜 주세요.");
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw Error("앱에 다시 로그인해 주세요.");
      const response = await fetch(cloudUrl + "/recharge-push/test-device", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || typeof result?.sent !== "number") {
        throw Error(result?.error || "푸시 서버가 응답하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      }
      if (result.failures) throw Error(result.error || "푸시를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.");
      status.textContent = "테스트 푸시를 보냈습니다. 휴대폰 알림창에서 ‘NRC 테스트 알림’을 확인해 주세요.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      enable.disabled = allow.disabled = test.disabled = false;
    }
  };
  tools.addEventListener("cyclechange", async () => {
    try {
      const registration = await navigator.serviceWorker.getRegistration("./");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) await save(subscription);
    } catch { status.textContent = "푸시 충전주기를 저장하지 못했습니다. 푸시 켜기 버튼을 다시 눌러 주세요."; }
  });
}
