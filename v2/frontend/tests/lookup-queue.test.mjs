import assert from "node:assert/strict";
import { runQueuedLookup } from "../js/lookup-queue.js";

const noSleep = async () => {};
const make = (statuses, extra = {}) => {
  const calls = { status: 0, progress: [], fallback: 0 };
  return {
    calls,
    args: {
      request: async () => ({ id: "job-1" }),
      status: async (id) => {
        assert.equal(id, "job-1");
        return statuses[Math.min(calls.status++, statuses.length - 1)];
      },
      fallback: async () => { calls.fallback++; return { ok: true, name: "로컬", total: 1 }; },
      onProgress: (phase) => calls.progress.push(phase),
      sleep: noSleep,
      intervalMs: 1000,
      maxMs: 5000,
      ...extra,
    },
  };
};

// 대기 → 실행 → 완료: 결과를 로컬 호출과 같은 모양({ ok, ...result })으로 돌려주고 진행 단계를 알린다
{
  const { args, calls } = make([
    { ok: true, status: "QUEUED" },
    { ok: true, status: "RUNNING" },
    { ok: true, status: "DONE", result: { name: "홍길동", total: 12, members: [{ role: "본" }], sourceAccountId: "a1" } },
  ]);
  const result = await runQueuedLookup(args);
  assert.deepEqual(result, { ok: true, name: "홍길동", total: 12, members: [{ role: "본" }], sourceAccountId: "a1" });
  assert.deepEqual(calls.progress, ["queued", "running"]);
  assert.equal(calls.fallback, 0);
}

// 최신 수집기 PC가 없으면(NO_LOOKUP_PC) 이 PC의 NRC Sync 직접 호출로 되돌아간다
{
  const { args, calls } = make([], {
    request: async () => { throw Object.assign(new Error("PC 없음"), { code: "NO_LOOKUP_PC" }); },
  });
  const result = await runQueuedLookup(args);
  assert.equal(result.name, "로컬");
  assert.deepEqual(calls.progress, ["local"]);
  assert.equal(calls.status, 0);
}

// 다른 요청 오류는 되돌아가지 않고 그대로 알린다(승인 계정 없음, 로그인 만료 등)
{
  const { args, calls } = make([], {
    request: async () => { throw Object.assign(new Error("승인된 계정이 없습니다"), { code: "NO_CREDENTIALS" }); },
  });
  await assert.rejects(runQueuedLookup(args), /승인된 계정이 없습니다/);
  assert.equal(calls.fallback, 0);
}

// 서버가 실패로 끝내면 그 문구를 보여 준다
{
  const { args } = make([{ ok: true, status: "RUNNING" }, { ok: true, status: "ERROR", message: "회원을 찾지 못했습니다." }]);
  await assert.rejects(runQueuedLookup(args), /회원을 찾지 못했습니다\./);
}

// 끝없이 RUNNING이면 정해진 시간 뒤 멈춘다
{
  const { args, calls } = make([{ ok: true, status: "RUNNING" }]);
  await assert.rejects(runQueuedLookup(args), /결과를 받지 못했습니다/);
  assert.equal(calls.status, 6); // 1초 간격으로 5초까지 확인한 뒤 멈춘다
}

console.log("lookup-queue tests passed");
