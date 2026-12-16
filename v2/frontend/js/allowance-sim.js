// 수당 시뮬레이션(관리자 전용): 위쪽 "사업자"·"회원" 칩을 계보도의 빈 자리로 끌어다 놓아(또는 칩을 누르고 빈 자리를 눌러) 가상 계보도를 쉽게 만든다.
// 사업자를 놓으면 본·서브1·서브2 박스가, 회원을 놓으면 본 박스 하나가 생긴다. 박스를 누르면 자세히 보기(수정·결과·시나리오 비교)가 팝업으로 열린다.
// 실제 회원 데이터와 연결하지 않고 이 브라우저에만 저장한다.
import { ranks } from "./closing-allowance.js?v=20261212-8";
import { boxRankTone } from "./box-tree.js?v=20261213-11";
import { PRESETS, SCENARIO_NONE, SCENARIO_CUSTOM, newNode, buildGroup, place, removeNode, walk, findNode, simulate, compareScenarios, defaultType, sampleTree, renumber, nextId, migrate } from "./allowance-sim-logic.js?v=20261217-6";

const STORAGE_KEY = "nrc.allowanceSim.v1";
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("ko-KR");
const won = (n) => `${fmt(n)}원`;
const LEG_NAMES = ["왼쪽 라인", "오른쪽 라인"];
const KIND_NAME = { biz: "사업자", member: "회원" };

function freshRoot() {
  const root = buildGroup(newNode({ id: "v0" }), "biz", "나", "GD");
  return renumber(root);
}
function loadTree() {
  try {
    const saved = migrate(JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"));
    if (saved) return renumber(saved);
  } catch {}
  return sampleTree();
}

export function allowanceSimPage(root) {
  let tree = loadTree();
  let selected = tree.id;
  let zoom = 1;
  let open = false;
  let armed = ""; // 칩을 눌러 두면 빈 자리를 눌러서도 놓을 수 있다(터치용)
  const save = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tree)); } catch {} };
  const scenarioLabel = (scenario) => {
    const key = scenario?.key || SCENARIO_NONE;
    if (key === SCENARIO_NONE) return "";
    if (key === SCENARIO_CUSTOM) return `직접 ${fmt(scenario.major)}/${fmt(scenario.minor)}`;
    return PRESETS.find((p) => p.key === key)?.label || "";
  };
  const options = (list, current) => list.map((item) => `<option value="${safe(item)}"${item === current ? " selected" : ""}>${safe(item)}</option>`).join("");

  const treeHtml = (results) => {
    const nodeHtml = (node) => {
      const r = results.byId.get(node.id);
      const badge = scenarioLabel(node.scenario);
      const slots = [0, 1].filter((i) => node.legs[i].length === 0).map((i) => `<li><div class="sim-slot${armed ? " armed" : ""}" data-sim-slot="${node.id}:${i}"><b>＋</b><small>${armed ? `${KIND_NAME[armed]} 놓기` : "여기에 놓기"}</small><small>${node.label} · ${LEG_NAMES[i]}</small></div></li>`);
      const kids = [0, 1].flatMap((i) => (node.legs[i].length ? [nodeHtml(node.legs[i][0])] : [slots.shift() || ""]));
      const row = { rankName: node.rank };
      return `<li><div class="box-node ${boxRankTone(row)}${node.id === selected ? " selected" : ""}${badge ? " lit" : ""}" data-sim-node="${node.id}"><b>${safe(node.name)}</b><small><span class="sim-label sim-label-${node.label === "본" ? "main" : "sub"}">${safe(node.label)}</span> ${safe(node.id)}</small><small>${safe(node.rank)}/${safe(node.certified)}</small><em>본인 ${fmt(node.ownNv)} NV</em><span class="box-line-total">라인 전체 ${fmt(r.total - r.own)}</span><span class="box-line-total box-grand-total">총(본인+전체) ${fmt(r.total)}</span><span class="sim-pay">수당 ${fmt(r.allowance)}원${r.costWon ? ` · 투입 ${fmt(r.costWon)}원` : ""}</span>${badge ? `<span class="box-badge">${safe(badge)}</span>` : ""}</div><ul>${kids.join("")}</ul></li>`;
    };
    return `<ul>${nodeHtml(tree)}</ul>`;
  };

  const detailHtml = (node, results) => {
    const r = results.byId.get(node.id);
    const scenarioKey = node.scenario?.key || SCENARIO_NONE;
    const scenarioOptions = [[SCENARIO_NONE, "마감 없음"], ...PRESETS.map((p) => [p.key, p.label]), [SCENARIO_CUSTOM, "직접 입력"]]
      .map(([key, label]) => `<option value="${key}"${key === scenarioKey ? " selected" : ""}>${label}</option>`).join("");
    const type = node.type || defaultType(node);
    const f = (path) => `data-sim-field="${node.id}:${path}"`;
    const custom = scenarioKey === SCENARIO_CUSTOM
      ? `<label>대실적 NV<input type="number" min="0" step="10000" value="${safe(node.scenario.major ?? 0)}" ${f("scenario.major")}></label><label>소실적 NV<input type="number" min="0" step="10000" value="${safe(node.scenario.minor ?? 0)}" ${f("scenario.minor")}></label>`
      : "";
    const salesText = r.sales == null ? '<span class="sim-warn" title="이 직급·실적은 지급 구간 밖이거나 인증직급 확인이 필요합니다">구간 밖</span>' : won(r.sales);
    const legRow = (i) => `<tr><th>${LEG_NAMES[i]}</th><td>${fmt(r.base[i])} NV</td><th>채움</th><td>${r.add[i] ? `+${fmt(r.add[i])} NV · ${won(r.cost[i])}` : "-"}</td></tr>`;
    const compare = compareScenarios(tree, node.id);
    const canDelete = node.id !== tree.id && node.label === "본";
    return `<section class="sim-detail"><div class="section-head"><div><h2>${safe(node.name)} <small class="help">${safe(node.label)} 코드 · ${safe(node.id)} · 자세히 보기</small></h2></div><button type="button" class="secondary compact" data-sim-close aria-label="닫기">닫기 ✕</button></div>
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
        <label>이름 <small>(본·서브1·서브2 같이 바뀜)</small><input value="${safe(node.name)}" ${f("name")}></label>
        <label>직급<select ${f("rank")}>${options(ranks, node.rank)}</select></label>
        <label>인증직급<select ${f("certified")}>${options(ranks, node.certified)}</select></label>
        <label>본인 NV<input type="number" min="0" step="10000" value="${safe(node.ownNv)}" ${f("ownNv")}></label>
        <label>직급장려금<select ${f("type")}><option value="new"${type === "new" ? " selected" : ""}>신규 승급</option><option value="keep"${type === "keep" ? " selected" : ""}>유지</option></select></label>
        <label>마감 시나리오<select ${f("scenario.key")}>${scenarioOptions}</select></label>${custom}
      </div>
      <div class="sim-buttons">${canDelete ? `<button type="button" class="secondary compact sim-danger" data-sim-del="${node.id}">이 사람 삭제(아래 포함)</button>` : `<span class="help">${node.id === tree.id ? "맨 위 박스는 삭제할 수 없습니다." : "서브 코드는 따로 삭제하지 않고 본 박스에서 사람 단위로 삭제합니다."}</span>`}</div>
      <div class="sim-compare"><h3 class="sim-h3">시나리오 비교 · ${safe(node.name)} ${safe(node.label)}</h3><p class="help">이 코드에 프리셋을 하나씩 적용했을 때의 결과입니다. 다른 코드는 지금 설정 그대로 두고 비교합니다. "구간 밖"이면 그 직급으로는 받을 수 없는 실적입니다(예: GD는 소실적 150만 NV까지). 위에서 직급을 올려 다시 비교해 보세요.</p>
      <div class="rc-wrap"><table class="rc-table"><thead><tr><th>시나리오</th><th class="num">대실적</th><th class="num">소실적</th><th class="num">매출장려금</th><th class="num">직급장려금</th><th class="num">투입 매출</th><th class="num">이 코드 순이익</th><th class="num">전체 수당</th><th class="num">전체 투입</th><th class="num">전체 순이익</th></tr></thead><tbody>${compare.map((row) => `<tr><td><b>${safe(row.label)}</b></td><td class="num">${fmt(row.node.majorNv)}</td><td class="num">${fmt(row.node.minorNv)}</td><td class="num">${row.node.sales == null ? "구간 밖" : fmt(row.node.sales)}</td><td class="num">${fmt(row.node.rankBonus ?? 0)}</td><td class="num">${fmt(row.node.costWon)}</td><td class="num">${fmt(row.node.net)}</td><td class="num">${fmt(row.totals.allowance)}</td><td class="num">${fmt(row.totals.costWon)}</td><td class="num"><b>${fmt(row.totals.net)}</b></td></tr>`).join("")}</tbody></table></div></div>
    </section>`;
  };

  const draw = () => {
    if (!findNode(tree, selected)) selected = tree.id;
    const keep = root.querySelector(".sim-treebox");
    const scroll = keep ? [keep.scrollLeft, keep.scrollTop] : [0, 0];
    const modalKeep = root.querySelector(".sim-modal-box");
    const modalTop = modalKeep ? modalKeep.scrollTop : 0;
    const results = simulate(tree);
    const t = results.totals;
    const target = findNode(tree, selected);
    root.innerHTML = `<section class="card"><div class="section-head"><div><h2>수당 시뮬레이션 <small class="help">관리자 전용 · 가상 계보도</small></h2><p class="help">아래 칩을 계보도의 빈 자리(점선 칸)로 끌어다 놓으세요. 사업자를 놓으면 본·서브1·서브2 박스가, 회원을 놓으면 본 박스 하나가 생깁니다. 박스를 누르면 자세히 보기가 열립니다. 실제 회원 데이터와는 연결되지 않고 이 브라우저에만 저장됩니다. 금액은 현재 수당 계산식 기준의 예상치입니다.</p></div><div class="sim-actions"><button type="button" class="secondary compact" data-sim-sample>예시 불러오기</button><button type="button" class="secondary compact" data-sim-reset>빈 계보도</button></div></div>
      <div class="sim-totals"><div><small>전체 수당</small><b>${won(t.allowance)}</b></div><div><small>투입 매출</small><b>${won(t.costWon)}</b></div><div><small>순이익</small><b class="${t.net >= 0 ? "sim-up" : "sim-down"}">${t.net >= 0 ? "" : "-"}${won(Math.abs(t.net))}</b></div>${t.unsupported ? `<div><small>구간 밖 코드</small><b class="sim-warn">${t.unsupported}개</b></div>` : ""}</div></section>
      <section class="card sim-treecard"><div class="section-head"><div class="sim-palette"><span class="help">끌어다 놓기 →</span><span class="sim-chip sim-chip-biz${armed === "biz" ? " armed" : ""}" draggable="true" data-sim-drag="biz" role="button" tabindex="0">사업자 <small>본·서브1·서브2</small></span><span class="sim-chip${armed === "member" ? " armed" : ""}" draggable="true" data-sim-drag="member" role="button" tabindex="0">회원 <small>본만</small></span></div><div class="sim-actions"><button type="button" class="secondary compact" data-sim-zoom="-1" aria-label="축소">−</button><span class="sim-zoomtext">${Math.round(zoom * 100)}%</span><button type="button" class="secondary compact" data-sim-zoom="1" aria-label="확대">＋</button></div></div>${armed ? `<p class="help sim-armed">${KIND_NAME[armed]} 칩을 선택했습니다. 점선 칸을 누르면 놓입니다. 칩을 다시 누르면 선택이 풀립니다.</p>` : ""}
        <div class="box-tree sim-treebox"><div class="tree-stage" style="zoom:${zoom}">${treeHtml(results)}</div></div></section>
      ${open ? `<div class="sim-modal" data-sim-backdrop><div class="sim-modal-box" role="dialog" aria-modal="true">${detailHtml(target, results)}</div></div>` : ""}`;
    const box = root.querySelector(".sim-treebox");
    if (box) { box.scrollLeft = scroll[0]; box.scrollTop = scroll[1]; }
    const modal = root.querySelector(".sim-modal-box");
    if (modal) modal.scrollTop = modalTop;
  };

  const setField = (node, path, raw) => {
    const [first, second] = path.split(".");
    if (first === "scenario") {
      node.scenario = { ...(node.scenario || { key: SCENARIO_NONE }) };
      node.scenario[second] = second === "key" ? raw : Math.max(0, Number(raw) || 0);
    } else if (first === "name") {
      walk(tree, (other) => { if (other.group && other.group === node.group) other.name = raw; });
      node.name = raw;
    } else if (first === "ownNv") node.ownNv = Math.max(0, Number(raw) || 0);
    else if (first === "rank") { node.rank = raw; if (ranks.indexOf(node.certified) < ranks.indexOf(raw)) node.certified = raw; node.type = ""; }
    else if (first === "certified") { node.certified = raw; node.type = ""; }
    else node[first] = raw;
  };

  const placeAt = (slot, kind) => {
    const [id, leg] = slot.split(":");
    const child = place(tree, id, Number(leg), kind, `${KIND_NAME[kind]}${nextId(tree).slice(1)}`, kind === "biz" ? "GD" : "회원");
    if (!child) return false;
    selected = child.id;
    return true;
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
  root.ondragstart = (event) => {
    const chip = event.target.closest?.("[data-sim-drag]");
    if (!chip) return;
    event.dataTransfer.setData("text/plain", chip.dataset.simDrag);
    event.dataTransfer.effectAllowed = "copy";
  };
  root.ondragover = (event) => {
    const slot = event.target.closest?.("[data-sim-slot]");
    root.querySelectorAll(".sim-slot.over").forEach((el) => { if (el !== slot) el.classList.remove("over"); });
    if (!slot) return;
    event.preventDefault();
    slot.classList.add("over");
  };
  root.ondrop = (event) => {
    const slot = event.target.closest?.("[data-sim-slot]");
    if (!slot) return;
    event.preventDefault();
    const kind = event.dataTransfer.getData("text/plain");
    if (!KIND_NAME[kind] || !placeAt(slot.dataset.simSlot, kind)) return;
    save();
    draw();
  };
  root.onclick = (event) => {
    const closeBtn = event.target.closest("[data-sim-close]");
    const chip = event.target.closest("[data-sim-drag]");
    const slot = event.target.closest("[data-sim-slot]");
    const box = event.target.closest("[data-sim-node]");
    const del = event.target.closest("[data-sim-del]");
    const zoomButton = event.target.closest("[data-sim-zoom]");
    if (event.target.dataset?.simBackdrop !== undefined || closeBtn) {
      open = false;
    } else if (chip) {
      armed = armed === chip.dataset.simDrag ? "" : chip.dataset.simDrag;
    } else if (slot) {
      if (!armed) { return; }
      if (!placeAt(slot.dataset.simSlot, armed)) return;
    } else if (box) {
      selected = box.dataset.simNode; open = true;
    } else if (del) {
      if (!confirm("이 사람과 그 아래 박스를 모두 삭제할까요?")) return;
      let parentOf = null;
      walk(tree, (node, parent) => { if (node.id === del.dataset.simDel) parentOf = parent; });
      removeNode(tree, del.dataset.simDel);
      selected = parentOf?.id || tree.id; open = false;
    } else if (zoomButton) {
      zoom = Math.min(1.6, Math.max(0.4, Math.round((zoom + Number(zoomButton.dataset.simZoom) * 0.1) * 10) / 10));
    } else if (event.target.closest("[data-sim-sample]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 예시로 바꿀까요?")) return;
      tree = sampleTree(); selected = tree.id; open = false;
    } else if (event.target.closest("[data-sim-reset]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 빈 계보도로 시작할까요?")) return;
      tree = freshRoot(); selected = tree.id; open = false;
    } else return;
    save();
    draw();
  };
  draw();
}
