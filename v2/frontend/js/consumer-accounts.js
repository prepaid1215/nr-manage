const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));

export function mountConsumerAccounts(section, request) {
  section.innerHTML = `<h2>소비자관리용 NRC 계정</h2>
    <p class="help">매출자별 회선 수집에 사용할 계정을 등록합니다.</p>
    <div class="schedule-list" data-account-list></div>
    <form data-account-form>
      <label>매출자 이름<input name="sellerName" maxlength="80" required></label>
      <label>NRC 아이디<input name="loginId" maxlength="128" autocomplete="off" required></label>
      <label>NRC 비밀번호<input name="password" type="password" maxlength="256" autocomplete="new-password" required></label>
      <button class="primary compact" type="submit">계정 추가</button>
      <button class="secondary compact" data-cancel type="button" hidden>수정 취소</button>
    </form><p class="connection-status" aria-live="polite" data-account-status></p>`;
  const form = section.querySelector("form");
  const cancel = form.querySelector("[data-cancel]");
  const submit = form.querySelector("[type=submit]");
  const list = section.querySelector("[data-account-list]");
  const status = section.querySelector("[data-account-status]");
  let accounts = [];
  let editing = null;

  function edit(account = null) {
    editing = account;
    form.reset();
    form.elements.sellerName.value = account?.seller_name ?? "";
    form.elements.loginId.disabled = Boolean(account);
    form.elements.loginId.required = !account;
    form.elements.password.required = !account;
    form.elements.password.placeholder = account ? "변경할 때만 입력" : "";
    submit.textContent = account ? "계정 수정 저장" : "계정 추가";
    cancel.hidden = !account;
  }

  async function load() {
    try {
      accounts = (await request("/consumer/accounts")).accounts;
      list.innerHTML = accounts.map((account, index) => `<article class="schedule-item">
        <b>${escapeHtml(account.seller_name)}</b>
        <button class="secondary compact" data-edit="${index}" type="button">수정</button>
        <button class="secondary compact" data-remove="${index}" type="button">삭제</button>
      </article>`).join("");
      status.textContent = accounts.length ? `등록한 매출자 계정 ${accounts.length}개` : "등록된 매출자 계정이 없습니다.";
    } catch (error) {
      status.textContent = error.message;
    }
  }

  cancel.onclick = () => edit();
  list.onclick = async event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-edit")) {
      edit(accounts[Number(button.dataset.edit)]);
      form.elements.sellerName.focus();
    }
    if (button.hasAttribute("data-remove")) {
      const account = accounts[Number(button.dataset.remove)];
      if (!confirm("이 매출자 계정의 로그인 정보를 삭제할까요? 수집된 회선과 이력은 보관됩니다.")) return;
      button.disabled = true;
      try {
        await request(`/consumer/accounts?id=${encodeURIComponent(account.id)}`, { method: "DELETE" });
        if (editing?.id === account.id) edit();
        await load();
      } catch (error) {
        status.textContent = error.message;
        button.disabled = false;
      }
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    status.textContent = "계정을 저장하는 중...";
    const body = { id: editing?.id, sellerName: form.elements.sellerName.value.trim(),
      loginId: form.elements.loginId.value.trim(), password: form.elements.password.value };
    form.elements.password.value = "";
    try {
      await request("/consumer/accounts", { method: "POST", body: JSON.stringify(body) });
      edit();
      await load();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  };
  return load();
}
