// 수당 시뮬레이션(관리자 전용): 가상 계보도를 박스(사람 한 명)로 보여 준다. 사업자 박스 안에는 코드 동그라미 3개(본·서브1·서브2), 회원 박스 안에는 1개.
// 동그라미나 박스를 누르면 자세히 보기(수정·결과·시나리오 비교)가 팝업으로 열린다. 실제 회원 데이터와 연결하지 않고 이 브라우저에만 저장한다.
import { ranks } from "./closing-allowance.js?v=20261212-8";
import { PRESETS, SCENARIO_NONE, SCENARIO_CUSTOM, newPerson, newCode, walk, findNode, simulate, compareScenarios, defaultType, sampleTree, renumber, nextId, migrate, codeKey } from "./allowance-sim-logic.js?v=20261217-5";

const STORAGE_KEY = "nrc.allowanceSim.v1";
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("ko-KR");
const won = (n) => `${fmt(n)}원`;
const LEG_NAMES = ["왼쪽 라인", "오른쪽 라인"];

function loadTree() {
  try {
    const saved = migrate(JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"));
    if (saved && saved.id) return renumber(saved);
  } catch {}
  return sampleTree();
}

export function allowanceSimPage(root) {
  let tree = loadTree();
  let selected = tree.id;
  let activeCode = 0;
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
  const codeName = (person, index) => (person.kind === "biz" ? person.codes[index].label : "코드");

  const treeHtml = (results) => {
    const personHtml = (person, leg) => {
      const r = results.byId.get(person.id);
      const circles = person.codes.map((code, index) => {
        const lit = scenarioLabel(code.scenario) ? " lit" : "";
        return `<button type="button" class="sim-circle${lit}${person.id === selected && index === activeCode ? " on" : ""}" data-sim-code="${person.id}:${index}" title="${safe(codeName(person, index))} · ${safe(scenarioLabel(code.scenario) || "마감 없음")}"><b>${safe(code.rank)}</b>${person.kind === "biz" ? `<small>${safe(code.label)}</small>` : ""}</button>`;
      }).join("");
      const kids = person.legs.flatMap((list, index) => list.map((child) => personHtml(child, index)));
      return `<li><div class="box-node sim-person${person.id === selected ? " selected" : ""}" data-sim-person="${person.id}"><b>${safe(person.name)}</b><small>${person.kind === "biz" ? "사업자" : "회원"} · ${safe(person.id)}${leg >= 0 ? ` · ${LEG_NAMES[leg]}` : ""}</small><div class="sim-circles ${person.kind}">${circles}</div><span class="box-line-total">총 ${fmt(r.total)} NV</span><span class="sim-pay">수당 ${fmt(r.allowance)}원${r.costWon ? ` · 투입 ${fmt(r.costWon)}원` : ""}</span></div>${kids.length ? `<ul>${kids.join("")}</ul>` : ""}</li>`;
    };
    return `<ul>${personHtml(tree, -1)}</ul>`;
  };

  const detailHtml = (person, results) => {
    const index = Math.min(activeCode, person.codes.length - 1);
    const code = person.codes[index];
    const pr = results.byId.get(person.id);
    const r = pr.codes[index];
    const scenarioKey = code.scenario?.key || SCENARIO_NONE;
    const scenarioOptions = [[SCENARIO_NONE, "마감 없음"], ...PRESETS.map((p) => [p.key, p.label]), [SCENARIO_CUSTOM, "직접 입력"]]
      .map(([key, label]) => `<option value="${key}"${key === scenarioKey ? " selected" : ""}>${label}</option>`).join("");
    const type = code.type || defaultType(code);
    const f = (path) => `data-sim-field="${person.id}:${index}:${path}"`;
    const custom = scenarioKey === SCENARIO_CUSTOM
      ? `<label>대실적 NV<input type="number" min="0" step="10000" value="${safe(code.scenario.major ?? 0)}" ${f("scenario.major")}></label><label>소실적 NV<input type="number" min="0" step="10000" value="${safe(code.scenario.minor ?? 0)}" ${f("scenario.minor")}></label>`
      : "";
    const salesText = r.sales == null ? '<span class="sim-warn" title="이 직급·실적은 지급 구간 밖이거나 인증직급 확인이 필요합니다">구간 밖</span>' : won(r.sales);
    const legLabel = index === 0 ? LEG_NAMES : ["-", "-"];
    const legRow = (i) => `<tr><th>${index === 0 ? LEG_NAMES[i] : `${legLabel[i]}`}</th><td>${fmt(r.base[i])} NV</td><th>채움</th><td>${r.add[i] ? `+${fmt(r.add[i])} NV · ${won(r.cost[i])}` : "-"}</td></tr>`;
    const tabs = person.kind === "biz"
      ? `<div class="sim-tabs">${person.codes.map((c, i) => `<button type="button" class="${i === index ? "on" : ""}" data-sim-tab="${i}">${safe(c.label)} <small>${safe(c.rank)}</small></button>`).join("")}</div>`
      : "";
    const compare = compareScenarios(tree, person.id, index);
    return `<section class="sim-detail"><div class="section-head"><div><h2>${safe(person.name)} <small class="help">${safe(person.id)} · ${person.kind === "biz" ? "사업자" : "회원"} · 자세히 보기</small></h2></div><button type="button" class="secondary compact" data-sim-close aria-label="닫기">닫기 ✕</button></div>
      ${tabs}
      <p class="help">${person.kind === "biz" ? `${safe(codeName(person, index))} 코드` : "코드 1개"} 기준입니다. ${index === 0 ? "아래에 붙인 사람들이 이 코드의 왼쪽·오른쪽 라인이 됩니다." : "서브 코드는 아래 사람 없이 자기 본인 NV와 마감으로만 계산하고, 총합은 이 사람의 총에 합산됩니다."}</p>
      <table class="detail-table inline"><tbody>
        <tr><th>직급</th><td>${safe(code.rank)}</td><th>인증직급</th><td>${safe(code.certified)}</td></tr>
        <tr><th>본인 NV</th><td>${fmt(code.ownNv)}</td><th>코드 총</th><td>${fmt(r.total)}</td></tr>
        ${index === 0 ? legRow(0) + legRow(1) : ""}
        <tr><th>대실적</th><td>${fmt(r.majorNv)}</td><th>소실적</th><td>${fmt(r.minorNv)}</td></tr>
        <tr><th>매출장려금</th><td>${salesText}</td><th>직급장려금</th><td>${won(r.rankBonus ?? 0)}</td></tr>
        <tr><th>코드 수당</th><td><b>${won(r.allowance)}</b></td><th>투입 매출</th><td>${won(r.costWon)}</td></tr>
        <tr><th>코드 순이익</th><td colspan="3"><b class="${r.net >= 0 ? "sim-up" : "sim-down"}">${r.net >= 0 ? "+" : "-"}${won(Math.abs(r.net))}</b></td></tr>
        ${person.kind === "biz" ? `<tr><th>사람 합계 수당</th><td><b>${won(pr.allowance)}</b></td><th>사람 합계 투입</th><td>${won(pr.costWon)}</td></tr>` : ""}
      </tbody></table>
      <h3 class="sim-h3">수정</h3>
      <div class="sim-fields">
        <label>이름<input value="${safe(person.name)}" data-sim-field="${person.id}:p:name"></label>
        <label>직급<select ${f("rank")}>${options(ranks, code.rank)}</select></label>
        <label>인증직급<select ${f("certified")}>${options(ranks, code.certified)}</select></label>
        <label>본인 NV<input type="number" min="0" step="10000" value="${safe(code.ownNv)}" ${f("ownNv")}></label>
        <label>직급장려금<select ${f("type")}><option value="new"${type === "new" ? " selected" : ""}>신규 승급</option><option value="keep"${type === "keep" ? " selected" : ""}>유지</option></select></label>
        <label>마감 시나리오<select ${f("scenario.key")}>${scenarioOptions}</select></label>${custom}
      </div>
      <h3 class="sim-h3">박스 아래에 추가</h3>
      <div class="sim-buttons">${[0, 1].map((leg) => `<span class="sim-addgroup">${LEG_NAMES[leg]} <button type="button" class="secondary compact" data-sim-add="${person.id}:${leg}:biz">+ 사업자</button><button type="button" class="secondary compact" data-sim-add="${person.id}:${leg}:member">+ 회원</button></span>`).join("")}${person.id === tree.id ? "" : `<button type="button" class="secondary compact sim-danger" data-sim-del="${person.id}">이 박스 삭제(아래 포함)</button>`}</div>
      <div class="sim-compare"><h3 class="sim-h3">시나리오 비교 · ${safe(person.name)} ${person.kind === "biz" ? safe(codeName(person, index)) : ""}</h3><p class="help">이 코드에 프리셋을 하나씩 적용했을 때의 결과입니다. 다른 코드는 지금 설정 그대로 두고 비교합니다. "구간 밖"이면 그 직급으로는 받을 수 없는 실적입니다(예: GD는 소실적 150만 NV까지). 위에서 직급을 올려 다시 비교해 보세요.</p>
      <div class="rc-wrap"><table class="rc-table"><thead><tr><th>시나리오</th><th class="num">대실적</th><th class="num">소실적</th><th class="num">매출장려금</th><th class="num">직급장려금</th><th class="num">투입 매출</th><th class="num">코드 순이익</th><th class="num">전체 수당</th><th class="num">전체 투입</th><th class="num">전체 순이익</th></tr></thead><tbody>${compare.map((row) => `<tr><td><b>${safe(row.label)}</b></td><td class="num">${fmt(row.node.majorNv)}</td><td class="num">${fmt(row.node.minorNv)}</td><td class="num">${row.node.sales == null ? "구간 밖" : fmt(row.node.sales)}</td><td class="num">${fmt(row.node.rankBonus ?? 0)}</td><td class="num">${fmt(row.node.costWon)}</td><td class="num">${fmt(row.node.net)}</td><td class="num">${fmt(row.totals.allowance)}</td><td class="num">${fmt(row.totals.costWon)}</td><td class="num"><b>${fmt(row.totals.net)}</b></td></tr>`).join("")}</tbody></table></div></div>
    </section>`;
  };

  const draw = () => {
    if (!findNode(tree, selected)) { selected = tree.id; activeCode = 0; }
    const keep = root.querySelector(".sim-treebox");
    const scroll = keep ? [keep.scrollLeft, keep.scrollTop] : [0, 0];
    const modalKeep = root.querySelector(".sim-modal-box");
    const modalTop = modalKeep ? modalKeep.scrollTop : 0;
    const results = simulate(tree);
    const t = results.totals;
    const target = findNode(tree, selected);
    activeCode = Math.min(activeCode, target.codes.length - 1);
    root.innerHTML = `<section class="card"><div class="section-head"><div><h2>수당 시뮬레이션 <small class="help">관리자 전용 · 가상 계보도</small></h2><p class="help">박스 하나가 사람 한 명입니다. 사업자는 동그라미 3개(본·서브1·서브2), 회원은 1개입니다. 실제 회원 데이터와는 연결되지 않고 이 브라우저에만 저장됩니다. 금액은 현재 수당 계산식 기준의 예상치입니다.</p></div><div class="sim-actions"><button type="button" class="secondary compact" data-sim-sample>예시 불러오기</button><button type="button" class="secondary compact" data-sim-reset>빈 계보도</button></div></div>
      <div class="sim-totals"><div><small>전체 수당</small><b>${won(t.allowance)}</b></div><div><small>투입 매출</small><b>${won(t.costWon)}</b></div><div><small>순이익</small><b class="${t.net >= 0 ? "sim-up" : "sim-down"}">${t.net >= 0 ? "" : "-"}${won(Math.abs(t.net))}</b></div>${t.unsupported ? `<div><small>구간 밖 코드</small><b class="sim-warn">${t.unsupported}개</b></div>` : ""}</div></section>
      <section class="card sim-treecard"><div class="section-head"><h2>가상 계보도</h2><div class="sim-actions"><button type="button" class="secondary compact" data-sim-zoom="-1" aria-label="축소">−</button><span class="sim-zoomtext">${Math.round(zoom * 100)}%</span><button type="button" class="secondary compact" data-sim-zoom="1" aria-label="확대">＋</button></div></div><p class="help">동그라미나 박스를 누르면 자세히 보기가 열립니다. 사람 추가는 자세히 보기에서 합니다. 아래 사람은 박스 전체에 붙습니다.</p>
        <div class="box-tree sim-treebox"><div class="tree-stage" style="zoom:${zoom}">${treeHtml(results)}</div></div></section>
      ${open ? `<div class="sim-modal" data-sim-backdrop><div class="sim-modal-box" role="dialog" aria-modal="true">${detailHtml(target, results)}</div></div>` : ""}`;
    const box = root.querySelector(".sim-treebox");
    if (box) { box.scrollLeft = scroll[0]; box.scrollTop = scroll[1]; }
    const modal = root.querySelector(".sim-modal-box");
    if (modal) modal.scrollTop = modalTop;
  };

  const setField = (person, scope, path, raw) => {
    if (scope === "p") { person[path] = raw; return; }
    const code = person.codes[Number(scope)];
    if (!code) return;
    const [first, second] = path.split(".");
    if (first === "scenario") {
      code.scenario = { ...(code.scenario || { key: SCENARIO_NONE }) };
      code.scenario[second] = second === "key" ? raw : Math.max(0, Number(raw) || 0);
    } else if (first === "ownNv") code.ownNv = Math.max(0, Number(raw) || 0);
    else if (first === "rank") { code.rank = raw; if (ranks.indexOf(code.certified) < ranks.indexOf(raw)) code.certified = raw; code.type = ""; }
    else if (first === "certified") { code.certified = raw; code.type = ""; }
    else code[first] = raw;
  };

  root.onchange = (event) => {
    const field = event.target.closest("[data-sim-field]");
    if (!field) return;
    const [id, scope, path] = field.dataset.simField.split(":");
    const person = findNode(tree, id);
    if (!person) return;
    setField(person, scope, path, field.value);
    save();
    draw();
  };
  root.onclick = (event) => {
    const closeBtn = event.target.closest("[data-sim-close]");
    const circle = event.target.closest("[data-sim-code]");
    const box = event.target.closest("[data-sim-person]");
    const tab = event.target.closest("[data-sim-tab]");
    const add = event.target.closest("[data-sim-add]");
    const del = event.target.closest("[data-sim-del]");
    const zoomButton = event.target.closest("[data-sim-zoom]");
    if (event.target.dataset?.simBackdrop !== undefined || closeBtn) {
      open = false;
    } else if (tab) {
      activeCode = Number(tab.dataset.simTab);
    } else if (circle) {
      const [id, index] = circle.dataset.simCode.split(":");
      selected = id; activeCode = Number(index); open = true;
    } else if (box) {
      selected = box.dataset.simPerson; activeCode = 0; open = true;
    } else if (add) {
      const [id, leg, kind] = add.dataset.simAdd.split(":");
      const person = findNode(tree, id);
      if (person) {
        let name = kind === "biz" ? "새 사업자" : "새 회원";
        const typed = prompt(`${kind === "biz" ? "사업자" : "회원"} 이름`, name);
        if (typed === null) return;
        name = typed.trim() || name;
        const child = newPerson({ id: nextId(tree), kind, name });
        person.legs[Number(leg)].push(child);
        selected = child.id; activeCode = 0;
      }
    } else if (del) {
      if (!confirm("이 박스와 그 아래 박스를 모두 삭제할까요?")) return;
      const doomed = del.dataset.simDel;
      let parentOf = null;
      walk(tree, (node, parent) => { if (node.id === doomed) parentOf = parent; });
      walk(tree, (node) => { node.legs = node.legs.map((leg) => leg.filter((child) => child.id !== doomed)); });
      selected = parentOf?.id || tree.id; activeCode = 0;
    } else if (zoomButton) {
      zoom = Math.min(1.6, Math.max(0.4, Math.round((zoom + Number(zoomButton.dataset.simZoom) * 0.1) * 10) / 10));
    } else if (event.target.closest("[data-sim-sample]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 예시로 바꿀까요?")) return;
      tree = sampleTree(); selected = tree.id; activeCode = 0; open = false;
    } else if (event.target.closest("[data-sim-reset]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 빈 계보도로 시작할까요?")) return;
      tree = newPerson({ id: "v1", name: "나", kind: "biz" }); selected = tree.id; activeCode = 0; open = false;
    } else return;
    save();
    draw();
  };
  draw();
}
