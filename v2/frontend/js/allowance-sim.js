// 수당 시뮬레이션(관리자 전용): 가상 계보도를 기본 계보도(박스·연결선)로 보여 주고, 박스를 누르면 오른쪽에 자세히 보기(편집·결과)가 나온다.
// 박스마다 마감 시나리오(80/80·160/160·300/300·하프루비·직접 입력)를 적용해 매출장려금·직급장려금과 투입 매출을 비교한다.
// 실제 회원 데이터와 연결하지 않고 이 브라우저에만 저장한다.
import { ranks } from "./closing-allowance.js?v=20261212-8";
import { boxTreeHtml } from "./box-tree.js?v=20261213-11";
import { PRESETS, SCENARIO_NONE, SCENARIO_CUSTOM, newNode, walk, findNode, simulate, compareScenarios, defaultType, sampleTree, renumber, nextId, newBusiness } from "./allowance-sim-logic.js?v=20261217-3";

const STORAGE_KEY = "nrc.allowanceSim.v1";
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("ko-KR");
const won = (n) => `${fmt(n)}원`;

function loadTree() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && saved.id && Array.isArray(saved.legs)) return renumber(saved);
  } catch {}
  return sampleTree();
}

export function allowanceSimPage(root) {
  let tree = loadTree();
  let selected = tree.id;
  let zoom = 1;
  let open = false;
  const save = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tree)); } catch {} };
  const scenarioLabel = (scenario) => {
    const key = scenario?.key || SCENARIO_NONE;
    if (key === SCENARIO_NONE) return "";
    if (key === SCENARIO_CUSTOM) return `직접 ${fmt(scenario.major)}/${fmt(scenario.minor)}`;
    return PRESETS.find((p) => p.key === key)?.label || "";
  };
  const options = (list, current) => list.map((item) => `<option value="${safe(item)}"${item === current ? " selected" : ""}>${safe(item)}</option>`).join("");

  // 기본 계보도(box-tree)가 읽는 형태로 바꾼다. 박스에는 이름·직급·본인 NV·라인 전체·총이 보이고, 마감 시나리오와 수당은 배지·메모로 붙인다.
  const buildCtx = (results) => {
    const byId = new Map(), children = new Map(), badges = {}, notes = {};
    walk(tree, (node, parent, leg) => {
      const r = results.byId.get(node.id);
      byId.set(node.id, { userId: node.id, userName: node.name, rankName: node.rank, rankMaxName: node.certified, ordPv: node.ownNv, maxPv: r.majorNv, minPv: r.minorNv });
      const label = scenarioLabel(node.scenario);
      if (label) badges[node.id] = label;
      notes[node.id] = `${parent ? `서브${leg + 1} 라인 · ` : ""}수당 ${fmt(r.allowance)}원${r.costWon ? ` · 투입 ${fmt(r.costWon)}원` : ""}`;
    });
    walk(tree, (node) => children.set(node.id, [...node.legs[0], ...node.legs[1]].map((child) => byId.get(child.id))));
    return { byId, children, badges, notes };
  };

  const detailHtml = (node, results) => {
    const r = results.byId.get(node.id);
    const scenarioKey = node.scenario?.key || SCENARIO_NONE;
    const scenarioOptions = [[SCENARIO_NONE, "마감 없음"], ...PRESETS.map((p) => [p.key, p.label]), [SCENARIO_CUSTOM, "직접 입력"]]
      .map(([key, label]) => `<option value="${key}"${key === scenarioKey ? " selected" : ""}>${label}</option>`).join("");
    const type = node.type || defaultType(node);
    const custom = scenarioKey === SCENARIO_CUSTOM
      ? `<label>대실적 NV<input type="number" min="0" step="10000" value="${safe(node.scenario.major ?? 0)}" data-sim-field="${node.id}:scenario.major"></label><label>소실적 NV<input type="number" min="0" step="10000" value="${safe(node.scenario.minor ?? 0)}" data-sim-field="${node.id}:scenario.minor"></label>`
      : "";
    const salesText = r.sales == null ? '<span class="sim-warn" title="이 직급·실적은 지급 구간 밖이거나 인증직급 확인이 필요합니다">구간 밖</span>' : won(r.sales);
    const legRow = (index) => `<tr><th>서브${index + 1} 라인</th><td>${fmt(r.base[index])} NV</td><th>채움</th><td>${r.add[index] ? `+${fmt(r.add[index])} NV · ${won(r.cost[index])}` : "-"}</td></tr>`;
    return `<section class="sim-detail"><div class="section-head"><div><h2>${safe(node.name)} <small class="help">${safe(node.id)} · 자세히 보기</small></h2></div><button type="button" class="secondary compact" data-sim-close aria-label="닫기">닫기 ✕</button></div>
      <table class="detail-table inline"><tbody>
        <tr><th>직급</th><td>${safe(node.rank)}</td><th>인증직급</th><td>${safe(node.certified)}</td></tr>
        <tr><th>본인 NV</th><td>${fmt(node.ownNv)}</td><th>총(본인+전체)</th><td>${fmt(r.total)}</td></tr>
        ${legRow(0)}${legRow(1)}
        <tr><th>대실적</th><td>${fmt(r.majorNv)}</td><th>소실적</th><td>${fmt(r.minorNv)}</td></tr>
        <tr><th>매출장려금</th><td>${salesText}</td><th>직급장려금</th><td>${won(r.rankBonus ?? 0)}</td></tr>
        <tr><th>수당 합계</th><td><b>${won(r.allowance)}</b></td><th>투입 매출</th><td>${won(r.costWon)}</td></tr>
        <tr><th>순이익</th><td colspan="3"><b class="${r.net >= 0 ? "sim-up" : "sim-down"}">${r.net >= 0 ? "+" : "-"}${won(Math.abs(r.net))}</b></td></tr>
      </tbody></table>
      <h3 class="sim-h3">수정</h3>
      <div class="sim-fields">
        <label>이름<input value="${safe(node.name)}" data-sim-field="${node.id}:name"></label>
        <label>직급<select data-sim-field="${node.id}:rank">${options(ranks, node.rank)}</select></label>
        <label>인증직급<select data-sim-field="${node.id}:certified">${options(ranks, node.certified)}</select></label>
        <label>본인 NV<input type="number" min="0" step="10000" value="${safe(node.ownNv)}" data-sim-field="${node.id}:ownNv"></label>
        <label>직급장려금<select data-sim-field="${node.id}:type"><option value="new"${type === "new" ? " selected" : ""}>신규 승급</option><option value="keep"${type === "keep" ? " selected" : ""}>유지</option></select></label>
        <label>마감 시나리오<select data-sim-field="${node.id}:scenario.key">${scenarioOptions}</select></label>${custom}
      </div>
      <h3 class="sim-h3">아래에 추가</h3><div class="sim-buttons">${[0, 1].map((leg) => `<span class="sim-addgroup">서브${leg + 1} 라인 <button type="button" class="secondary compact" data-sim-add="${node.id}:${leg}:biz">+ 사업자(본·서브1·서브2)</button><button type="button" class="secondary compact" data-sim-add="${node.id}:${leg}:member">+ 회원</button></span>`).join("")}${node.id === tree.id ? "" : `<button type="button" class="secondary compact sim-danger" data-sim-del="${node.id}">이 박스 삭제(아래 포함)</button>`}</div>
    </section>`;
  };

  const compareHtml = (target, results) => {
    const rows = compareScenarios(tree, target.id);
    return `<section class="sim-compare"><h3 class="sim-h3">시나리오 비교 · ${safe(target.name)}</h3><p class="help">트리에서 고른 박스에 프리셋을 하나씩 적용했을 때의 결과입니다. 다른 박스는 지금 설정 그대로 두고 비교합니다. 순이익은 수당에서 부족분을 채우는 투입 매출을 뺀 값입니다. 매출장려금이 "구간 밖"이면 그 직급으로는 받을 수 없는 실적입니다(예: GD는 소실적 150만 NV까지). 자세히 보기에서 직급을 올려 다시 비교해 보세요.</p>
      <div class="rc-wrap"><table class="rc-table"><thead><tr><th>시나리오</th><th class="num">대실적</th><th class="num">소실적</th><th class="num">매출장려금</th><th class="num">직급장려금</th><th class="num">투입 매출</th><th class="num">이 박스 순이익</th><th class="num">전체 수당</th><th class="num">전체 투입</th><th class="num">전체 순이익</th></tr></thead><tbody>${rows.map((row) => `<tr><td><b>${safe(row.label)}</b></td><td class="num">${fmt(row.node.majorNv)}</td><td class="num">${fmt(row.node.minorNv)}</td><td class="num">${row.node.sales == null ? "구간 밖" : fmt(row.node.sales)}</td><td class="num">${fmt(row.node.rankBonus ?? 0)}</td><td class="num">${fmt(row.node.costWon)}</td><td class="num">${fmt(row.node.net)}</td><td class="num">${fmt(row.totals.allowance)}</td><td class="num">${fmt(row.totals.costWon)}</td><td class="num"><b>${fmt(row.totals.net)}</b></td></tr>`).join("")}</tbody></table></div></section>`;
  };

  const draw = () => {
    if (!findNode(tree, selected)) selected = tree.id;
    const keep = root.querySelector(".sim-treebox");
    const scroll = keep ? [keep.scrollLeft, keep.scrollTop] : [0, 0];
    const results = simulate(tree);
    const t = results.totals;
    const ctx = buildCtx(results);
    const target = findNode(tree, selected);
    root.innerHTML = `<section class="card"><div class="section-head"><div><h2>수당 시뮬레이션 <small class="help">관리자 전용 · 가상 계보도</small></h2><p class="help">가상 계보도를 만들고 박스를 누르면 오른쪽에 자세히 보기가 나옵니다. 박스마다 마감 시나리오를 골라 수당을 계산합니다. 실제 회원 데이터와는 연결되지 않고 이 브라우저에만 저장됩니다. 금액은 현재 수당 계산식 기준의 예상치입니다.</p></div><div class="sim-actions"><button type="button" class="secondary compact" data-sim-sample>예시 불러오기</button><button type="button" class="secondary compact" data-sim-reset>빈 계보도</button></div></div>
      <div class="sim-totals"><div><small>전체 수당</small><b>${won(t.allowance)}</b></div><div><small>투입 매출</small><b>${won(t.costWon)}</b></div><div><small>순이익</small><b class="${t.net >= 0 ? "sim-up" : "sim-down"}">${t.net >= 0 ? "" : "-"}${won(Math.abs(t.net))}</b></div>${t.unsupported ? `<div><small>구간 밖 박스</small><b class="sim-warn">${t.unsupported}개</b></div>` : ""}</div></section>
      <section class="card sim-treecard"><div class="section-head"><h2>가상 계보도</h2><div class="sim-actions"><button type="button" class="secondary compact" data-sim-zoom="-1" aria-label="축소">−</button><span class="sim-zoomtext">${Math.round(zoom * 100)}%</span><button type="button" class="secondary compact" data-sim-zoom="1" aria-label="확대">＋</button></div></div><p class="help">박스를 누르면 자세히 보기가 열립니다. 사업자나 회원 추가도 자세히 보기에서 합니다.</p>
        <div class="box-tree sim-treebox"><div class="tree-stage" style="zoom:${zoom}">${boxTreeHtml(ctx, tree.id, { depth: 30, badges: ctx.badges, notes: ctx.notes, selectedId: selected, hideDate: true })}</div></div></section>
      ${open ? `<div class="sim-modal" data-sim-backdrop><div class="sim-modal-box" role="dialog" aria-modal="true">${detailHtml(target, results)}${compareHtml(target, results)}</div></div>` : ""}`;
    const box = root.querySelector(".sim-treebox");
    if (box) { box.scrollLeft = scroll[0]; box.scrollTop = scroll[1]; }
  };

  const setField = (node, path, raw) => {
    const [first, second] = path.split(".");
    if (first === "scenario") {
      node.scenario = { ...(node.scenario || { key: SCENARIO_NONE }) };
      node.scenario[second] = second === "key" ? raw : Math.max(0, Number(raw) || 0);
      return;
    }
    if (first === "ownNv") node.ownNv = Math.max(0, Number(raw) || 0);
    else if (first === "rank") { node.rank = raw; if (ranks.indexOf(node.certified) < ranks.indexOf(raw)) node.certified = raw; node.type = ""; }
    else if (first === "certified") { node.certified = raw; node.type = ""; }
    else node[first] = raw;
  };

  root.onchange = (event) => {
    const field = event.target.closest("[data-sim-field]");
    if (!field) return;
    const [id, path] = field.dataset.simField.split(":");
    const node = findNode(tree, id);
    if (!node) return;
    setField(node, path, field.value);
    save();
    draw();
  };
  root.onclick = (event) => {
    const member = event.target.closest("[data-member]");
    const add = event.target.closest("[data-sim-add]");
    const closeBtn = event.target.closest("[data-sim-close]");
    const del = event.target.closest("[data-sim-del]");
    const zoomButton = event.target.closest("[data-sim-zoom]");
    if (event.target.dataset?.simBackdrop !== undefined || closeBtn) {
      open = false;
    } else if (member) {
      selected = member.dataset.member; open = true;
    } else if (add) {
      const [id, leg, kind] = add.dataset.simAdd.split(":");
      const node = findNode(tree, id);
      if (node) {
        let child;
        if (kind === "biz") {
          const name = prompt("사업자 이름 (본·서브1·서브2 박스 이름 앞에 붙습니다)", "새 사업자");
          if (name === null) return;
          child = newBusiness(tree, name.trim() || "새 사업자");
        } else child = newNode({ id: nextId(tree), name: "새 회원", rank: "회원", ownNv: 0 });
        node.legs[Number(leg)].push(child);
        selected = child.id;
      }
    } else if (del) {
      if (!confirm("이 박스와 그 아래 박스를 모두 삭제할까요?")) return;
      const doomed = del.dataset.simDel;
      let parentOf = null;
      walk(tree, (node, parent) => { if (node.id === doomed) parentOf = parent; });
      walk(tree, (node) => { node.legs = node.legs.map((leg) => leg.filter((child) => child.id !== doomed)); });
      selected = parentOf?.id || tree.id;
    } else if (zoomButton) {
      zoom = Math.min(1.6, Math.max(0.4, Math.round((zoom + Number(zoomButton.dataset.simZoom) * 0.1) * 10) / 10));
    } else if (event.target.closest("[data-sim-sample]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 예시로 바꿀까요?")) return;
      tree = sampleTree(); selected = tree.id;
    } else if (event.target.closest("[data-sim-reset]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 빈 계보도로 시작할까요?")) return;
      tree = newNode({ id: "v1", name: "나", rank: "GD", certified: "GD", ownNv: 0 }); selected = tree.id;
    } else return;
    save();
    draw();
  };
  draw();
}
