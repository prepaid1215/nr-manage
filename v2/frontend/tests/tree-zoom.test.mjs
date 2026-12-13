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
