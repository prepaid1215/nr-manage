export const dailyPanel = `<section class="panel daily" aria-labelledby="dailyTitle">
 <div class="daily-top">
  <div class="daily-title"><h1 id="dailyTitle">일일 마감</h1>
   <div class="daily-date"><button id="dailyPrev" aria-label="전날">‹</button><input type="hidden" id="dailyCloseDate"><button id="dailyDateDisplay" class="date-display" aria-label="마감 날짜 선택" aria-expanded="false" aria-controls="calendarPopover"></button><button id="dailyCalendar" class="calendar-button" aria-label="달력 열기" aria-expanded="false" aria-controls="calendarPopover" title="날짜 선택"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M16 3v4M8 3v4M3 10h18"/><path d="M8 14h2m4 0h2m-8 3h2"/></svg></button><button id="dailyNext" aria-label="다음날">›</button>
<div id="calendarPopover" class="calendar-popover" role="dialog" aria-label="마감 날짜 선택" hidden>
 <div class="calendar-header"><button id="calendarPrev" aria-label="이전 달">‹</button><strong id="calendarMonth" aria-live="polite"></strong><button id="calendarNext" aria-label="다음 달">›</button></div>
 <div class="calendar-week" aria-hidden="true"><span>일</span><span>월</span><span>화</span><span>수</span><span>목</span><span>금</span><span>토</span></div>
 <div class="calendar-grid" id="calendarGrid"></div>
 <div class="calendar-footer"><button id="calendarToday">오늘</button><button id="calendarClose">닫기</button></div>
</div></div>
  </div>
  <button class="primary daily-copy" id="copyDailyClose"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/></svg><span>마감 복사</span></button>
 </div>
 <div class="daily-summary">
  <div class="daily-stat"><div class="stat-label"><span>신규개통</span><span class="daily-count" id="dailyNewCount">—</span></div><div class="stat-value"><span id="dailyNewAmount">—</span><small>원</small></div></div>
  <div class="daily-stat"><div class="stat-label"><span>재충전</span><span class="daily-count" id="dailyRechargeCount">—</span></div><div class="stat-value"><span id="dailyRechargeAmount">—</span><small>원</small></div></div>
  <div class="daily-stat total"><div class="stat-label"><span>총 마감 금액</span><span class="daily-count" id="dailyTotalCount">—</span></div><div class="stat-value"><span id="dailyTotalAmount">—</span><small>원</small></div></div>
 </div>
 <div class="daily-actions">
  <div class="daily-main-buttons">
   <button class="primary" id="dailyNew">＋ 신규개통 양도</button>
   <button class="soft-primary" id="dailyRecharge">＋ 재충전 양도</button>
  </div>

 </div>
 <details class="daily-options">
  <summary>요금잔액 및 캘린더 파일</summary>
  <div class="daily-close-form">
   <label>현재요금잔액<input id="dailyBalance" type="number" min="0" placeholder="처음 한 번만 직접 입력하세요"></label>
   <button id="makeDailyClose" type="button">마감 내역 만들기</button>
   <button id="calendarDailyClose" type="button">캘린더 파일 저장</button>
  </div>
 </details>
 <p id="dailyCloseError" class="error" role="alert"></p>
 <details class="daily-records"><summary><span>최근 양도 기록 <span class="muted" id="dailyRecordCount">—</span></span></summary>
  <div class="tablewrap"><table><thead><tr><th>소비자명</th><th>구분</th><th>처리일</th><th>금액</th><th></th></tr></thead><tbody id="dailyRows"></tbody></table></div>
 </details>
</section>`;

const dialogs = `<dialog id="modal" class="dialog" aria-labelledby="modalTitle"><div class="modal-header"><h2 id="modalTitle"></h2><div class="modal-actions"><button id="copyModal">복사</button><button id="closeModal">닫기</button></div></div><pre id="message"></pre><p class="muted" id="modalNote"></p><a class="primary sms-open" id="openSms" hidden>문자 앱 열기</a><p class="copy-feedback" id="copyFeedback" role="status" aria-live="polite"></p></dialog>
<dialog id="saveSuccess" class="dialog save-success" aria-labelledby="successTitle" aria-describedby="successDetail">
 <div class="success-symbol" aria-hidden="true"><svg viewBox="0 0 36 36"><path d="M8 18.5 15.1 25.5 28 11.6"/></svg></div>
 <div class="success-copy"><h2 id="successTitle"></h2><p id="successDetail"></p></div>
 <button class="primary" id="successOK">확인</button>
</dialog>`;

export const customerRowDialogs = `<div class="row-menu" id="rowMenu" role="menu" hidden><button type="button" role="menuitem" id="rowDelete"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></svg>삭제</button><button type="button" role="menuitem" id="rowContact">연락처 저장</button></div>
<dialog id="deleteDialog" class="dialog delete-dialog" aria-labelledby="deleteTitle"><div class="delete-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></svg></div><h2 id="deleteTitle">소비자를 삭제할까요?</h2><p class="muted" id="deleteDescription"></p><div class="delete-actions"><button type="button" id="deleteCancel">취소</button><button type="button" id="deleteConfirm">삭제</button></div></dialog>`;

export function mountCharcoalDialogs(root) {
  root.insertAdjacentHTML("beforeend", dialogs);
  const preview = root.querySelector("#modal");
  const success = root.querySelector("#saveSuccess");
  const title = root.querySelector("#modalTitle");
  const message = root.querySelector("#message");
  const note = root.querySelector("#modalNote");
  const feedback = root.querySelector("#copyFeedback");
  const copy = root.querySelector("#copyModal");
  const openSms = root.querySelector("#openSms");

  function animateClose(dialog) {
    if (!dialog.open || dialog.classList.contains("is-closing")) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      dialog.close();
      return;
    }
    dialog.classList.add("is-closing");
    setTimeout(() => {
      dialog.close();
      dialog.classList.remove("is-closing");
    }, 260);
  }

  function showSuccess(heading, detail) {
    if (!success.isConnected) return;
    root.querySelector("#successTitle").textContent = heading;
    root.querySelector("#successDetail").textContent = detail;
    if (!success.open) success.showModal();
  }

  for (const dialog of [preview, success]) {
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      animateClose(dialog);
    });
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) {
        animateClose(dialog);
      }
    });
  }
  root.querySelector("#closeModal").onclick = () => animateClose(preview);
  root.querySelector("#successOK").onclick = () => animateClose(success);
  copy.onclick = async () => {
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(message.textContent);
      if (!preview.open) return;
      copy.textContent = "복사 완료";
      showSuccess("복사가 완료되었습니다.", note.textContent);
    } catch {
      feedback.textContent = "복사하지 못했어요. 내용을 직접 선택해 복사해 주세요.";
      feedback.classList.add("visible");
    } finally {
      copy.disabled = false;
    }
  };

  function showPreview(heading, body, detail, smsUrl) {
    title.textContent = heading;
    message.textContent = body;
    note.textContent = detail;
    feedback.textContent = "";
    feedback.classList.remove("visible");
    copy.textContent = "복사";
    openSms.hidden = !smsUrl;
    if (smsUrl) openSms.href = smsUrl;
    if (!preview.open) preview.showModal();
  }
  return { showSuccess, showPreview };
}

export function mountClosingCalendar(root, initialDate, onChange) {
  const date = root.querySelector("#dailyCloseDate");
  const display = root.querySelector("#dailyDateDisplay");
  const trigger = root.querySelector("#dailyCalendar");
  const popover = root.querySelector("#calendarPopover");
  const grid = root.querySelector("#calendarGrid");
  const monthHeading = root.querySelector("#calendarMonth");
  const formatDate = (day) => [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-");
  const parseDate = (value) => new Date(value + "T12:00:00");
  let viewMonth = parseDate(initialDate);
  let opener = trigger;

  function setDate(value, notify = true) {
    date.value = value;
    display.textContent = value;
    if (notify) onChange();
  }
  function render() {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const offset = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();
    const today = formatDate(new Date());
    monthHeading.textContent = year + "년 " + (month + 1) + "월";
    grid.innerHTML = '<span class="calendar-blank"></span>'.repeat(offset);
    for (let day = 1; day <= days; day++) {
      const value = formatDate(new Date(year, month, day));
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calendar-day";
      button.classList.toggle("selected", value === date.value);
      button.classList.toggle("today", value === today);
      button.setAttribute("aria-label", monthHeading.textContent + " " + day + "일");
      button.setAttribute("aria-pressed", String(value === date.value));
      button.textContent = day;
      button.onclick = () => {
        setDate(value);
        close(true);
      };
      grid.append(button);
    }
  }
  function close(restoreFocus) {
    popover.hidden = true;
    for (const button of [display, trigger]) button.setAttribute("aria-expanded", "false");
    if (restoreFocus) opener.focus();
  }
  for (const button of [display, trigger]) {
    button.onclick = () => {
      if (!popover.hidden) {
        close(true);
        return;
      }
      opener = button;
      viewMonth = parseDate(date.value);
      render();
      popover.hidden = false;
      for (const toggle of [display, trigger]) toggle.setAttribute("aria-expanded", "true");
      grid.querySelector(".selected")?.focus();
    };
  }
  for (const [id, offset] of [["dailyPrev", -1], ["dailyNext", 1]]) {
    root.querySelector("#" + id).onclick = () => {
      const day = parseDate(date.value);
      day.setDate(day.getDate() + offset);
      setDate(formatDate(day));
      viewMonth = day;
      if (!popover.hidden) render();
    };
  }
  for (const [id, offset] of [["calendarPrev", -1], ["calendarNext", 1]]) {
    root.querySelector("#" + id).onclick = () => {
      viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + offset, 1);
      render();
    };
  }
  root.querySelector("#calendarToday").onclick = () => {
    setDate(formatDate(new Date()));
    close(true);
  };
  root.querySelector("#calendarClose").onclick = () => close(true);
  const panel = root.querySelector(".daily");
  panel.onclick = (event) => {
    if (!popover.hidden && !event.target.closest(".daily-date")) close(false);
  };
  panel.onkeydown = (event) => {
    if (!popover.hidden && event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  };
  setDate(initialDate, false);
}
