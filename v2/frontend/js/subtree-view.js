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
const KEEP = 30; // 기록 탭 사람들의 계보도를 함께 보관(저장 공간이 모자라면 오래된 것부터 뺀다)

// 가져오기 결과(서버 대기열 kind='subtree')를 저장용 모양으로.
export function viewFromResult(result, member = {}) {
  return {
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
}

// ---- 서버 보관(nrc_subtree_views, 20261213090000_subtree_views.sql) ----
// 수집 PC가 계보 작업을 끝내면 서버가 저장하고, 매일 자동으로 다시 가져온다. 화면은 서버 것과 이 브라우저 것을 합쳐
// (같은 사람은 더 최근 것) 이 브라우저에도 저장하고, 브라우저에만 있던 것은 서버에 올린다. 표가 없으면 조용히 브라우저만 쓴다.
export function viewFromRow(row) {
  return {
    rootId: String(row.root_id),
    rootName: row.root_name || "",
    rankCd: row.rank_cd || "",
    sourceAccountId: row.source_account_id || "",
    fetchedAt: row.fetched_at,
    payDate: row.pay_date || "",
    total: Number(row.total || (row.rst_lst || []).length),
    salesCount: Number(row.sales_count ?? (row.members || []).length),
    rstLst: row.rst_lst || [],
    members: row.members || [],
  };
}
function rowFromView(meId, v) {
  return {
    owner_id: meId,
    source_account_id: v.sourceAccountId || "",
    root_id: String(v.rootId),
    root_name: v.rootName || "",
    rank_cd: v.rankCd || null,
    pay_date: v.payDate || null,
    total: Number(v.total || v.rstLst.length),
    sales_count: Number(v.salesCount || 0),
    rst_lst: v.rstLst,
    members: v.members || [],
    fetched_at: v.fetchedAt || new Date().toISOString(),
  };
}
// 같은 기준 회원은 더 최근에 가져온 것 하나만, 최근 것부터 keep개.
export function mergeViews(a, b, keep = KEEP) {
  const best = new Map();
  for (const v of [...(a || []), ...(b || [])]) {
    const id = String(v.rootId);
    const old = best.get(id);
    if (!old || String(v.fetchedAt || "") > String(old.fetchedAt || "")) best.set(id, v);
  }
  return [...best.values()].sort((x, y) => String(y.fetchedAt || "").localeCompare(String(x.fetchedAt || ""))).slice(0, keep);
}
// supabase 모듈은 필요할 때만 불러온다(이 파일을 Node 테스트에서도 읽을 수 있게).
const db = async () => (await import("./supabase.js?v=20260829-34")).supabase;
let syncing = null;
export function syncViewsFromServer(meId) {
  if (!meId) return Promise.resolve(false);
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const supabase = await db();
      const { data, error } = await supabase.from("nrc_subtree_views").select("*").eq("owner_id", meId).order("fetched_at", { ascending: false }).limit(KEEP);
      if (error) throw error;
      const key = savedViewsKey(meId);
      const local = loadViews(key);
      const server = (data || []).map(viewFromRow);
      const onServer = new Map(server.map((v) => [String(v.rootId), v]));
      const upload = local.filter((v) => {
        const s = onServer.get(String(v.rootId));
        return !s || String(v.fetchedAt || "") > String(s.fetchedAt || "");
      });
      if (upload.length) {
        try {
          await supabase.from("nrc_subtree_views").upsert(upload.map((v) => rowFromView(meId, v)), { onConflict: "owner_id,source_account_id,root_id" });
        } catch {}
      }
      saveViews(key, mergeViews(server, local));
      emit();
      return true;
    } catch {
      return false; // 표가 아직 없음(SQL 적용 전) 등: 브라우저 저장만 쓴다.
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}
export async function deleteViewOnServer(meId, view) {
  try {
    const supabase = await db();
    await supabase.from("nrc_subtree_views").delete().eq("owner_id", meId).eq("root_id", String(view.rootId)).eq("source_account_id", view.sourceAccountId || "");
  } catch {}
}

// ---- 계보도 가져오기 대기열(앱 전체에서 하나) ----
// 기록 탭에 사람을 추가하면 그 사람마다 아래 10단계 계보를 차례로 가져와 내 계보도에 쌓는다. 화면을 옮겨도 계속된다(앱을 닫으면 멈춤).
// 오늘 이미 가져온 사람은 건너뛴다(force면 다시). 진행이 바뀔 때마다 window에 "nrc-subtree-queue" 이벤트를 보낸다.
const queue = { items: [], current: null, done: 0, failed: [], fetch: null, meId: "" };
const emit = () => { try { window.dispatchEvent(new CustomEvent("nrc-subtree-queue")); } catch {} };
export function subtreeQueueState() {
  return { current: queue.current, waiting: queue.items.map((m) => m.userName || m.userId), done: queue.done, failed: queue.failed.slice() };
}
export function enqueueSubtrees(meId, fetchSubtree, members, { force = false } = {}) {
  if (!fetchSubtree || !meId) return 0;
  queue.fetch = fetchSubtree;
  queue.meId = meId;
  const today = new Date().toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });
  const saved = loadViews(savedViewsKey(meId));
  let added = 0;
  for (const m of members || []) {
    const id = String(m?.userId || "").replace(/\D/g, "");
    if (!id) continue;
    if (queue.current?.userId === id || queue.items.some((x) => x.userId === id)) continue;
    const old = saved.find((v) => String(v.rootId) === id);
    if (!force && old?.fetchedAt && new Date(old.fetchedAt).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" }) === today) continue;
    queue.items.push({ ...m, userId: id });
    added += 1;
  }
  if (added) {
    emit();
    if (!queue.current) runQueue();
  }
  return added;
}
async function runQueue() {
  while (queue.items.length) {
    const member = queue.items.shift();
    queue.current = { ...member, step: "queued" };
    emit();
    try {
      const result = await queue.fetch(member, member.sourceAccountId || "", (step) => {
        if (queue.current) queue.current.step = step;
        emit();
      });
      if (!Array.isArray(result?.rstLst) || !result.rstLst.length) throw Error("NRC에서 계보를 받지 못했습니다.");
      const key = savedViewsKey(queue.meId);
      saveViews(key, upsertView(loadViews(key), viewFromResult(result, member)));
      queue.done += 1;
    } catch (error) {
      queue.failed.push(`${member.userName || member.userId}: ${error?.message || error}`);
    }
    queue.current = null;
    emit();
  }
}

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
  let mode = views.length > 1 ? "all" : "one"; // all = 가져온 계보도를 위에서부터 모두 펼쳐 보기, one = 하나만 크게(박스 눌러 이동)
  // 기록 탭에 열어 둔 사람 순서(계정 상관없이). 펼쳐 보기 순서와 "기록 탭 사람들 계보도 가져오기"에 쓴다.
  const recordCodes = () => {
    const codes = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith("nrc.records.tabs.")) continue;
        const saved = JSON.parse(localStorage.getItem(k) || "null");
        for (const c of saved?.codes || []) if (/^\d+$/.test(String(c)) && !codes.includes(String(c))) codes.push(String(c));
      }
    } catch {}
    return codes;
  };

  host.innerHTML = `<div class="section-head"><div><h2>사람별 계보도 (아래 10단계)</h2><p class="help">기록 탭에 사람을 추가하면 그 사람마다 아래 10단계 계보도를 NRC에서 가져와 여기에 차례로 펼쳐 보여 줍니다(내 계보 10단계 밖 사람 포함). 승인된 수집 PC(NRC Sync 최신 버전)가 한 명씩 가져오며 한 명에 1~5분 걸립니다. 이름으로 한 명만 따로 찾아 가져올 수도 있습니다.</p></div></div>
<div class="rc-controls"><label>회원 이름<input id="stName" placeholder="예: 김문경" autocomplete="off"></label><button class="secondary compact" id="stFind" type="button">NRC에서 찾기</button></div>
<p class="help" id="stStatus"></p><div class="error" id="stError"></div><div id="stFound"></div>
<div class="rc-controls" style="align-items:center"><button class="secondary compact" id="stFromRecords" type="button" title="기록 탭에 열어 둔 사람마다 아래 10단계를 차례로 가져옵니다">기록 탭 사람들 계보도 가져오기</button><span class="help" id="stQueue"></span></div>
<div id="stSaved" class="rc-controls" style="flex-wrap:wrap"></div><div id="stView"></div>`;
  const el = (id) => host.querySelector(`#${id}`);
  const live = () => host.isConnected;
  const status = (text) => { if (live()) el("stStatus").textContent = text; };
  const fail = (text) => { if (live()) el("stError").textContent = text; };

  const drawSaved = () => {
    el("stSaved").innerHTML = views.length
      ? `<span class="help">가져온 계보도:</span>${views.length > 1 ? `<span class="rc-ptab${mode === "all" ? " active" : ""}"><button type="button" data-st-all>전체 펼쳐 보기 (${views.length})</button></span>` : ""}${views
          .map((v) => `<span class="rc-ptab${mode === "one" && current && String(current.rootId) === String(v.rootId) ? " active" : ""}"><button type="button" data-st-open="${safe(v.rootId)}">${safe(maskNo(v.rootName || v.rootId))} ${safe(maskNo(v.rootId))}</button><button type="button" data-st-drop="${safe(v.rootId)}" title="목록에서 지우기">×</button></span>`)
          .join("")}`
      : "";
  };

  const models = new Map(); // 펼쳐 보기에서 계보마다 다시 계산하지 않게(가져온 시각이 같으면 재사용)
  const modelOf = (v) => {
    const k = `${v.rootId}|${v.fetchedAt}`;
    if (!models.has(k)) models.set(k, buildPerformanceModel({ rstLst: v.rstLst, members: v.members || [] }));
    return models.get(k);
  };
  const drawAll = () => {
    const box = el("stView");
    const order = recordCodes();
    const rank = (v) => {
      const i = order.indexOf(String(v.rootId));
      return i < 0 ? 1e6 : i;
    };
    const list = [...views].sort((a, b) => rank(a) - rank(b));
    const btn = 'class="secondary compact" style="width:auto;margin:0;white-space:nowrap"';
    box.innerHTML = `<div class="tree-focus-bar"><span>가져온 계보도 ${list.length}개 · 기록 탭 순서</span><div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><span style="display:flex;gap:4px"><button ${btn} data-st-zoom="out" type="button" aria-label="축소">−</button><button ${btn} data-st-zoom="reset" type="button">${Math.round(zoom * 100)}%</button><button ${btn} data-st-zoom="in" type="button" aria-label="확대">＋</button></span><label style="display:flex;align-items:center;gap:4px;white-space:nowrap">단계 <select id="stDepth" style="width:auto">${[3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option value="${n}"${n === depth ? " selected" : ""}>${n}</option>`).join("")}</select></label></div></div>${list
      .map((v) => {
        let tree;
        try {
          const model = modelOf(v);
          const notes = Object.fromEntries(model.missingSalesIds.map((id) => [id, "매출 미수집"]));
          tree = boxTreeHtml({ byId: model.byId, children: model.children }, String(v.rootId), { depth, notes, hideDate: true, showLines: true, edgeTotals: true });
        } catch (error) {
          tree = `<p class="error">계보를 그리지 못했습니다: ${safe(error.message || error)}</p>`;
        }
        const fetched = v.fetchedAt ? new Date(v.fetchedAt).toLocaleString("ko-KR") : "-";
        return `<div class="st-sec" data-st-sec="${safe(v.rootId)}"><div class="tree-focus-bar" style="margin-top:14px"><span><b>${safe(v.rootName || maskNo(v.rootId))} ${safe(maskNo(v.rootId))}</b> <small class="help">${safe(fetched)} · ${number(v.total || v.rstLst.length)}명</small></span><div style="display:flex;gap:6px"><button ${btn} data-st-reload="${safe(v.rootId)}" type="button">다시 가져오기</button><button ${btn} data-st-open="${safe(v.rootId)}" type="button">크게 보기</button><button ${btn} data-st-drop="${safe(v.rootId)}" type="button" aria-label="지우기">×</button></div></div><div class="box-tree pannable-tree" style="overflow:auto;max-height:75vh"><div class="tree-stage" style="zoom:${zoom}">${tree}</div></div></div>`;
      })
      .join("")}`;
  };

  const drawView = () => {
    const box = el("stView");
    if (mode === "all" && views.length > 1) return drawAll();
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
      const view = viewFromResult(result, member);
      views = upsertView(views, view);
      saveViews(key, views);
      current = view;
      focus = view.rootId;
      mode = "one";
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
    if (t.closest("#stFromRecords")) {
      const codes = recordCodes();
      if (!codes.length) return fail("기록 탭에 열어 둔 사람이 없습니다. 기록 탭에서 + 로 사람을 먼저 추가하세요.");
      fail("");
      const n = enqueueSubtrees(me.id, tools.fetchSubtree, codes.map((userId) => ({ userId })));
      if (!n) status("기록 탭 사람들의 계보도는 오늘 이미 모두 가져왔습니다.");
      return;
    }
    if (t.closest("[data-st-all]")) {
      mode = "all";
      return draw();
    }
    const reload = t.closest("[data-st-reload]");
    if (reload) {
      const v = views.find((x) => String(x.rootId) === reload.dataset.stReload);
      enqueueSubtrees(me.id, tools.fetchSubtree, [{ userId: reload.dataset.stReload, userName: v?.rootName || "", rankCd: v?.rankCd || "", sourceAccountId: v?.sourceAccountId || "" }], { force: true });
      return;
    }
    const pick = t.closest("[data-st-pick]");
    if (pick) return fetchFor(found[Number(pick.dataset.stPick)]);
    const open = t.closest("[data-st-open]");
    if (open) {
      mode = "one";
      current = views.find((v) => String(v.rootId) === open.dataset.stOpen) || current;
      focus = String(current.rootId);
      return draw();
    }
    const drop = t.closest("[data-st-drop]");
    if (drop) {
      const gone = views.find((v) => String(v.rootId) === drop.dataset.stDrop);
      if (gone) deleteViewOnServer(me.id, gone);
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
      host.querySelectorAll("#stView .tree-stage").forEach((stage) => (stage.style.zoom = zoom));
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
      const sec = box.closest("[data-st-sec]");
      if (sec) {
        // 펼쳐 보기에서 박스를 누르면 그 계보를 크게 열고 그 사람을 맨 위로.
        mode = "one";
        current = views.find((v) => String(v.rootId) === sec.dataset.stSec) || current;
        focus = String(box.dataset.member);
        return draw();
      }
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

  const showQueue = () => {
    if (!live()) return;
    const q = subtreeQueueState();
    const who = (m) => m ? `${m.userName || maskNo(m.userId)}` : "";
    el("stQueue").textContent = q.current
      ? `계보도 가져오는 중: ${who(q.current)}${q.current.step === "running" ? " (NRC에서 읽는 중, 1~5분)" : " (수집 PC 기다리는 중)"}${q.waiting.length ? ` · 대기 ${q.waiting.length}명` : ""}`
      : q.failed.length
        ? `가져오지 못함: ${q.failed.slice(-3).join(" / ")}`
        : "";
  };
  const onQueue = () => {
    if (!live()) {
      window.removeEventListener("nrc-subtree-queue", onQueue);
      return;
    }
    const before = views.length;
    views = loadViews(key);
    if (!current && views.length) {
      current = views[0];
      focus = String(current.rootId);
    }
    if (views.length > 1 && before <= 1) mode = "all";
    showQueue();
    draw();
  };
  window.addEventListener("nrc-subtree-queue", onQueue);
  showQueue();
  draw();
  syncViewsFromServer(me.id); // 서버에 보관된 계보도(다른 PC에서 가져온 것·매일 자동 갱신된 것)를 합친다
}
