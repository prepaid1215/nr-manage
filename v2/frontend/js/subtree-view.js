import { maskNo } from "./member-no.js?v=20261213-11";
// 내 계보도 "10단계 밖 하위 보기": NRC 계보도의 '회원명 검색'처럼 산하 회원 한 명을 맨 위에 두고
// 그 아래 10단계를 NRC에서 가져와 박스 계보도로 보여 준다. 매일 수집은 나를 기준으로 10단계까지만 가져오므로
// 그보다 깊은 조직은 이렇게 기준을 옮겨 가며 본다.
// tools: lookupMember(name, account, onProgress) = 기록 탭 "NRC에서 찾기"와 같은 이름 검색,
//        fetchSubtree(member, account, onProgress) = 서버 대기열 kind='subtree' 작업(수집기 20261213 이상).
// 가져온 결과는 이 브라우저에만 최근 5개까지 저장한다(서버 저장 없음).

import { boxTreeHtml } from "./box-tree.js?v=20261213-11";
import { buildPerformanceModel } from "./performance-calculator.js?v=20261108-3";

const safe = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const number = (value) => Number(value || 0).toLocaleString("ko-KR");
const KEEP = 5;

export function savedViewsKey(meId) {
  return `nrc.subtree.views.${meId}`;
}

// 같은 기준 회원은 새 결과로 바꾸고, 최신 것이 앞에 오도록 최대 KEEP개만 남긴다.
export function upsertView(list, view, keep = KEEP) {
  return [view, ...(list || []).filter((item) => String(item.rootId) !== String(view.rootId))].slice(0, keep);
}

// 이름 찾기 결과 중 기준으로 쓸 수 있는 코드(회원번호가 있는 것)만, 본코드·서브1·서브2 순서 그대로.
export function pickableMembers(found) {
  return (found?.members || []).filter((m) => String(m.userId || "").replace(/\D/g, ""));
}

export function loadViews(key) {
  try {
    const list = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(list) ? list.filter((v) => v && v.rootId && Array.isArray(v.rstLst)) : [];
  } catch {
    return [];
  }
}

export function saveViews(key, list) {
  // 저장 공간이 부족하면 오래된 것부터 빼고 다시 시도한다. 끝내 못 넣어도 화면에는 그대로 보여 준다.
  for (let n = list.length; n > 0; n--) {
    try {
      localStorage.setItem(key, JSON.stringify(list.slice(0, n)));
      return;
    } catch {}
  }
}

export function subtreeCard(host, me, tools = {}) {
  const key = savedViewsKey(me.id);
  let views = loadViews(key);
  let current = views[0] || null;
  let focus = current ? String(current.rootId) : "";
  let depth = 10;
  let zoom = 1;
  let busy = false;

  host.innerHTML = `<div class="section-head"><div><h2>10단계 밖 하위 보기</h2><p class="help">NRC 계보도의 '회원명 검색'처럼 산하 회원 한 명을 맨 위에 두고 그 아래 10단계를 NRC에서 가져옵니다. 위 계보도는 나를 기준으로 10단계까지만 있어서, 더 깊은 조직은 여기서 기준을 옮겨 가며 봅니다. 승인된 수집 PC(NRC Sync 최신 버전)가 가져오며 1~5분쯤 걸립니다.</p></div></div>
<div class="rc-controls"><label>회원 이름<input id="stName" placeholder="예: 김문경" autocomplete="off"></label><button class="secondary compact" id="stFind" type="button">NRC에서 찾기</button></div>
<p class="help" id="stStatus"></p><div class="error" id="stError"></div><div id="stFound"></div>
<div id="stSaved" class="rc-controls" style="flex-wrap:wrap"></div><div id="stView"></div>`;
  const el = (id) => host.querySelector(`#${id}`);
  const live = () => host.isConnected;
  const status = (text) => { if (live()) el("stStatus").textContent = text; };
  const fail = (text) => { if (live()) el("stError").textContent = text; };

  const drawSaved = () => {
    el("stSaved").innerHTML = views.length
      ? `<span class="help">가져온 기준:</span>${views
          .map((v) => `<span class="rc-ptab${current && String(current.rootId) === String(v.rootId) ? " active" : ""}"><button type="button" data-st-open="${safe(v.rootId)}">${safe(maskNo(v.rootName || v.rootId))} ${safe(maskNo(v.rootId))}</button><button type="button" data-st-drop="${safe(v.rootId)}" title="목록에서 지우기">×</button></span>`)
          .join("")}`
      : "";
  };

  const drawView = () => {
    const box = el("stView");
    if (!current) {
      box.innerHTML = "";
      return;
    }
    let model;
    try {
      model = buildPerformanceModel({ rstLst: current.rstLst, members: current.members || [] });
    } catch (error) {
      box.innerHTML = `<p class="error">계보를 그리지 못했습니다: ${safe(error.message || error)}</p>`;
      return;
    }
    if (!model.byId.has(focus)) focus = String(current.rootId);
    const focusRow = model.byId.get(focus);
    const parentId = focusRow && focus !== String(current.rootId) ? String(focusRow.ppId || "") : "";
    const fetched = current.fetchedAt ? new Date(current.fetchedAt).toLocaleString("ko-KR") : "-";
    const salesNote = current.salesCount < current.total
      ? ` · 매출은 위 단계부터 ${number(current.salesCount)}명까지 읽었습니다(나머지는 값 없음)`
      : "";
    const btn = 'class="secondary compact" style="width:auto;margin:0;white-space:nowrap"';
    const notes = Object.fromEntries(model.missingSalesIds.map((id) => [id, "매출 미수집"]));
    box.innerHTML = `<div class="tree-focus-bar"><span>기준: <b>${safe(maskNo(current.rootName || current.rootId))} ${safe(maskNo(current.rootId))}</b>${focus !== String(current.rootId) ? ` → <b>${safe(maskNo(focusRow?.userName || focus))} ${safe(maskNo(focus))}</b>` : ""}</span><div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">${parentId && model.byId.has(parentId) ? `<button ${btn} id="stUp" type="button">상위로</button>` : ""}${focus !== String(current.rootId) ? `<button ${btn} id="stTop" type="button">맨 위로</button>` : ""}<button ${btn} id="stRefresh" type="button">다시 가져오기</button><span style="display:flex;gap:4px"><button ${btn} data-st-zoom="out" type="button" aria-label="축소">−</button><button ${btn} data-st-zoom="reset" type="button">${Math.round(zoom * 100)}%</button><button ${btn} data-st-zoom="in" type="button" aria-label="확대">＋</button></span><label style="display:flex;align-items:center;gap:4px;white-space:nowrap">단계 <select id="stDepth" style="width:auto">${[3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option value="${n}"${n === depth ? " selected" : ""}>${n}</option>`).join("")}</select></label></div></div>
<p class="help">가져온 시각 ${safe(fetched)} · ${number(current.total || current.rstLst.length)}명${salesNote}. 박스를 누르면 그 사람을 맨 위로 놓고 다시 그립니다. Shift + 마우스 휠(맥 트랙패드는 핀치)로 확대·축소합니다. 맨 아래 박스보다 더 깊은 곳은 그 사람 이름으로 다시 찾아 가져오세요.</p>
<div class="box-tree pannable-tree" style="overflow:auto"><div class="tree-stage" style="zoom:${zoom}">${boxTreeHtml({ byId: model.byId, children: model.children }, focus, { depth, notes, hideDate: true, showLines: true, edgeTotals: true })}</div></div>`;
  };

  const draw = () => {
    if (!live()) return;
    drawSaved();
    drawView();
  };

  const fetchFor = async (member) => {
    if (busy) return;
    busy = true;
    fail("");
    el("stFound").innerHTML = "";
    const label = `${member.userName || ""} ${member.userId}`.trim();
    status(`${label} 기준 계보를 요청하는 중...`);
    try {
      const result = await tools.fetchSubtree(member, member.sourceAccountId || "", (step) =>
        status(step === "running" ? `${label}: 수집 PC가 NRC에서 계보와 매출을 읽는 중... (1~5분)` : `${label}: 수집 PC를 기다리는 중...`));
      if (!Array.isArray(result?.rstLst) || !result.rstLst.length) throw Error("NRC에서 계보를 받지 못했습니다.");
      const view = {
        rootId: String(result.rootId || member.userId),
        rootName: result.rootName || member.userName || "",
        rankCd: member.rankCd || "",
        sourceAccountId: result.sourceAccountId || member.sourceAccountId || "",
        fetchedAt: new Date().toISOString(),
        payDate: result.payDate || "",
        total: Number(result.total || result.rstLst.length),
        salesCount: Number(result.salesCount ?? (result.members || []).length),
        rstLst: result.rstLst,
        members: result.members || [],
      };
      views = upsertView(views, view);
      saveViews(key, views);
      current = view;
      focus = view.rootId;
      status(`${label} 기준 계보를 가져왔습니다.`);
      draw();
    } catch (error) {
      status("");
      fail(error?.message || String(error));
    } finally {
      busy = false;
    }
  };

  let found = [];
  const find = async () => {
    const name = el("stName").value.trim();
    if (!name) {
      fail("찾을 회원 이름을 입력하세요.");
      return;
    }
    fail("");
    el("stFound").innerHTML = "";
    const button = el("stFind");
    button.disabled = true;
    status(`'${name}'을(를) NRC에서 찾는 중...`);
    try {
      const result = await tools.lookupMember(name, "", (step) =>
        status(step === "running" ? `'${name}': 수집 PC가 NRC에서 찾는 중...` : step === "local" ? `'${name}': 이 PC의 NRC Sync로 찾는 중...` : `'${name}': 수집 PC를 기다리는 중...`));
      found = pickableMembers(result).map((m) => ({ ...m, sourceAccountId: result.sourceAccountId || "" }));
      if (!live()) return;
      if (!found.length) {
        status(`'${name}' 이름의 산하 회원을 찾지 못했습니다.`);
        return;
      }
      status(`${found.length}개 코드를 찾았습니다. 기준으로 볼 코드를 고르세요.`);
      el("stFound").innerHTML = `<div class="schedule-list">${found
        .map((m, i) => `<article style="display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap"><span><b>${safe(m.userName)}</b> ${safe(maskNo(m.userId))} · ${safe(m.rankName || m.rankNewName || "")}${m.role && m.role !== "단독" ? ` · ${safe(m.role)}` : ""}${m.sponsorName ? ` · 후원인 ${safe(m.sponsorName)}` : ""}</span><button class="primary compact" type="button" data-st-pick="${i}">이 사람 기준으로 보기</button></article>`)
        .join("")}</div>`;
    } catch (error) {
      status("");
      fail(error?.message || String(error));
    } finally {
      if (live()) button.disabled = false;
    }
  };

  host.addEventListener("click", (event) => {
    // 위 '내 계보도' 카드의 클릭 처리(불 켜기 등)로 넘어가지 않게 한다.
    event.stopPropagation();
    const t = event.target;
    if (t.closest("#stFind")) return find();
    const pick = t.closest("[data-st-pick]");
    if (pick) return fetchFor(found[Number(pick.dataset.stPick)]);
    const open = t.closest("[data-st-open]");
    if (open) {
      current = views.find((v) => String(v.rootId) === open.dataset.stOpen) || current;
      focus = String(current.rootId);
      return draw();
    }
    const drop = t.closest("[data-st-drop]");
    if (drop) {
      views = views.filter((v) => String(v.rootId) !== drop.dataset.stDrop);
      saveViews(key, views);
      if (current && String(current.rootId) === drop.dataset.stDrop) {
        current = views[0] || null;
        focus = current ? String(current.rootId) : "";
      }
      return draw();
    }
    const zoomBtn = t.closest("[data-st-zoom]");
    if (zoomBtn) {
      const kind = zoomBtn.dataset.stZoom;
      zoom = Math.min(1.6, Math.max(0.3, Number((kind === "out" ? zoom - 0.1 : kind === "in" ? zoom + 0.1 : 1).toFixed(2))));
      const stage = host.querySelector("#stView .tree-stage");
      if (stage) stage.style.zoom = zoom;
      const label = host.querySelector('[data-st-zoom="reset"]');
      if (label) label.textContent = `${Math.round(zoom * 100)}%`;
      return;
    }
    if (t.closest("#stTop")) {
      focus = String(current.rootId);
      return drawView();
    }
    if (t.closest("#stUp")) {
      const row = current.rstLst.find((r) => String(r.userId) === focus);
      if (row?.ppId) focus = String(row.ppId);
      return drawView();
    }
    if (t.closest("#stRefresh")) {
      return fetchFor({ userId: current.rootId, userName: current.rootName, rankCd: current.rankCd, sourceAccountId: current.sourceAccountId });
    }
    const box = t.closest("[data-member]");
    if (box) {
      focus = String(box.dataset.member);
      return drawView();
    }
  });
  host.addEventListener("change", (event) => {
    event.stopPropagation();
    if (event.target.id === "stDepth") {
      depth = Number(event.target.value) || 10;
      drawView();
    }
  });
  host.addEventListener("input", (event) => event.stopPropagation());
  host.addEventListener("keydown", (event) => {
    if (event.target.id === "stName" && event.key === "Enter") {
      event.preventDefault();
      find();
    }
  });

  draw();
}
