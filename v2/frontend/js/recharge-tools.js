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

function accountFor(userId) {
  try { return JSON.parse(localStorage.getItem(accountKey(userId))) || {}; }
  catch { return {}; }
}

export function rechargeSmsUrl(userId, phone, date, agent = navigator.userAgent) {
  const { bank, number, holder } = accountFor(userId);
  const lines = [
    "안녕하세요. 앤텔레콤입니다.",
    "선불폰 요금 충전 안내드립니다.",
    `충전 예정일은 ${date}입니다. 이용이 끊기지 않도록 예정일까지 충전 부탁드립니다.`,
  ];
  if (bank && number && holder) lines.push("", `입금 계좌 ${bank} ${number}`, `예금주 ${holder}`);
  lines.push("", "이미 충전하셨다면 이 문자는 확인만 부탁드립니다. 감사합니다.");
  const isiOS = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  return `sms:${encodeURIComponent(phone)}${isiOS ? "&" : "?"}body=${encodeURIComponent(lines.join("\n"))}`;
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

export function mountRechargeTools(anchor, userId, cycleDays) {
  anchor.insertAdjacentHTML("afterend", `<details class="transfer-history recharge-tools">
    <summary>충전 알림 · 입금 계좌</summary>
    <form class="customer-export-tools">
      <label>은행명 <input name="bank" maxlength="40"></label>
      <label>계좌번호 <input name="number" inputmode="numeric" maxlength="40"></label>
      <label>예금주 <input name="holder" maxlength="40"></label>
      <button type="submit">계좌 저장</button>
      <p class="help" aria-live="polite" data-account-status>입력한 계좌는 이 기기에 저장되고 충전 요청 문자에 들어갑니다.</p>
    </form>
    <div class="customer-export-tools">
      <fieldset>
        <legend>푸시 받을 날짜</legend>
        <label><input type="checkbox" value="3" data-lead checked> D-3</label>
        <label><input type="checkbox" value="2" data-lead> D-2</label>
        <label><input type="checkbox" value="1" data-lead> D-1</label>
      </fieldset>
      <button type="button" data-enable>이 기기 푸시 켜기 · 설정 저장</button>
      <button type="button" data-test>이 기기에 테스트 푸시 보내기</button>
      <button type="button" data-disable>이 기기 푸시 끄기</button>
      <p class="help" aria-live="polite" data-push-status></p>
    </div>
  </details>`);
  const tools = anchor.nextElementSibling;
  const form = tools.querySelector("form");
  const status = tools.querySelector("[data-push-status]");
  const enable = tools.querySelector("[data-enable]");
  const disable = tools.querySelector("[data-disable]");
  const test = tools.querySelector("[data-test]");
  const leadControls = [...tools.querySelectorAll("[data-lead]")];
  const leadKey = 'nrc-recharge-lead-days:' + userId;
  try {
    const stored = JSON.parse(localStorage.getItem(leadKey)) || [3];
    for (const input of leadControls) input.checked = stored.includes(Number(input.value));
  } catch {}
  const selectedDays = () => leadControls.filter(input => input.checked).map(input => Number(input.value));
  for (const input of leadControls) {
    input.onchange = () => { status.textContent = "변경 사항을 적용하려면 푸시 설정을 저장해 주세요."; };
  }
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const account = accountFor(userId);
  for (const field of ["bank", "number", "holder"]) form.elements[field].value = account[field] || "";
  form.onsubmit = event => {
    event.preventDefault();
    const values = Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, value.trim()]));
    const count = Object.values(values).filter(Boolean).length;
    const feedback = tools.querySelector("[data-account-status]");
    if (count > 0 && count < 3) { feedback.textContent = "은행명, 계좌번호, 예금주를 모두 입력해 주세요."; return; }
    if (count && (!/^[0-9 -]+$/.test(values.number) || !/[0-9]/.test(values.number))) {
      feedback.textContent = "계좌번호는 숫자와 하이픈으로 입력해 주세요.";
      return;
    }
    localStorage.setItem(accountKey(userId), JSON.stringify(values));
    feedback.textContent = count ? "입금 계좌를 저장했습니다." : "저장된 입금 계좌를 지웠습니다.";
    tools.dispatchEvent(new Event("accountchange"));
  };
  if (!supported) {
    enable.disabled = disable.disabled = test.disabled = true;
    status.textContent = "푸시를 지원하는 브라우저에서 열어 주세요. 아이폰은 홈 화면에 추가한 앱에서 설정할 수 있습니다.";
    return;
  }
  async function save(subscription, leadDays) {
    const { endpoint, keys } = subscription.toJSON();
    const { error } = await supabase.from("recharge_push_devices").upsert({
      endpoint, owner_id: userId, p256dh: keys.p256dh, auth_secret: keys.auth, cycle_days: cycleDays(), ...(leadDays ? { lead_days: leadDays } : {}),
    }, { onConflict: "endpoint" });
    if (error) throw error;
  }
  enable.onclick = async () => {
    enable.disabled = disable.disabled = test.disabled = true;
    const leadDays = selectedDays();
    if (!leadDays.length) {
      status.textContent = "푸시 받을 날짜를 하나 이상 선택해 주세요.";
      enable.disabled = disable.disabled = test.disabled = false;
      return;
    }
    let created;
    try {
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
    } catch (error) {
      await created?.unsubscribe().catch(() => {});
      status.textContent = error instanceof Error ? error.message : "푸시 등록에 실패했습니다. 잠시 후 다시 시도해 주세요.";
    } finally { enable.disabled = disable.disabled = test.disabled = false; }
  };
  test.onclick = async () => {
    enable.disabled = disable.disabled = test.disabled = true;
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
      enable.disabled = disable.disabled = test.disabled = false;
    }
  };
  disable.onclick = async () => {
    enable.disabled = disable.disabled = test.disabled = true;
    try { await disableRechargePush(); status.textContent = "이 기기의 푸시를 껐습니다."; }
    catch { status.textContent = "알림 등록 정리에 실패했습니다. 잠시 후 다시 시도해 주세요."; }
    finally { enable.disabled = disable.disabled = test.disabled = false; }
  };
  tools.addEventListener("cyclechange", async () => {
    try {
      const registration = await navigator.serviceWorker.getRegistration("./");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) await save(subscription);
    } catch { status.textContent = "푸시 충전주기를 저장하지 못했습니다. 푸시 켜기 버튼을 다시 눌러 주세요."; }
  });
}
