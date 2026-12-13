import assert from "node:assert/strict";
import { wheelDelta, accumulate } from "../js/tree-zoom.js";

// Shift를 누르면 브라우저가 세로 휠을 가로(deltaX)로 바꿔 보낸다 → 큰 쪽을 쓴다.
assert.equal(wheelDelta({ deltaX: -100, deltaY: 0, deltaMode: 0 }), -100);
assert.equal(wheelDelta({ deltaX: 0, deltaY: 120, deltaMode: 0 }), 120);
assert.equal(wheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 }), 99); // 줄 단위 → 픽셀

// 위로 굴리면 확대, 아래로 굴리면 축소. 트랙패드의 작은 값은 모아서 한 단계.
assert.deepEqual(accumulate(0, -100), { total: 0, action: "in" });
assert.deepEqual(accumulate(0, 100), { total: 0, action: "out" });
let step = accumulate(0, 20);
assert.equal(step.action, null);
step = accumulate(step.total, 20);
assert.equal(step.action, null);
step = accumulate(step.total, 25);
assert.equal(step.action, "out");
assert.equal(step.total, 0);

console.log("Tree zoom tests passed.");

// 맥: Shift+마우스 휠이 가로 스크롤로 바뀌며 shiftKey가 빠져도, Shift를 누르고 있으면 확대·축소로 본다.
import { zoomGesture } from "../js/tree-zoom.js";
assert.equal(zoomGesture({ shiftKey: true }), "shift");
assert.equal(zoomGesture({ shiftKey: false }, true), "shift");
assert.equal(zoomGesture({ shiftKey: false }, false), null);
assert.equal(zoomGesture({ ctrlKey: true }), "pinch"); // 트랙패드 핀치
assert.equal(zoomGesture({ shiftKey: true, metaKey: true }), null);
console.log("Tree zoom gesture tests passed.");

// 커서 기준: 커서가 박스 가운데(비율 0.5)였는데 확대 뒤 박스가 오른쪽·아래로 커졌으면 그만큼 움직인다.
import { anchorShift } from "../js/tree-zoom.js";
const anchor = { fx: 0.5, fy: 0.5, x: 150, y: 120 };
assert.deepEqual(anchorShift(anchor, { left: 100, top: 100, width: 100, height: 40 }), { dx: 0, dy: 0 });
assert.deepEqual(anchorShift(anchor, { left: 100, top: 100, width: 120, height: 48 }), { dx: 10, dy: 4 });
console.log("Tree zoom anchor tests passed.");
