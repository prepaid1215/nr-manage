// Uses an isolated PGlite instance. Pass the directory containing @electric-sql/pglite.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { PGlite } = createRequire(resolve(process.argv[2], "package.json"))("@electric-sql/pglite");
const migration = name => readFileSync(join(__dirname, "../migrations", name + ".sql"), "utf8");

(async () => {
  const db = new PGlite();
  const owner = "11111111-1111-4111-8111-111111111111";
  const pc = "22222222-2222-4222-8222-222222222222";
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
  const enqueue = async () => (await rows("select enqueue_due_cloud_schedules() as n"))[0].n;
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
      create function auth.role() returns text language sql as $$select 'service_role'::text$$;
      create function auth.uid() returns uuid language sql as $$select '${owner}'::uuid$$;
      create table profiles(id uuid primary key); create table app_admins(user_id uuid primary key);`);
    for (const name of ["005_local_sync_snapshots","013_multi_pc_sync_queue","014_cloud_sync","015_multi_cloud_credentials",
      "031_schedule_frequency","20261108083355_pc_registration_and_preferred_collection","20261211120000_retry_failed_pc_jobs"]) {
      await db.exec(migration(name));
    }
    await db.query("insert into profiles values ($1)", [owner]);
    await db.query("insert into nrc_sync_devices(id,owner_id,device_name,source_account_id,status) values ($1,$2,'PC','a','OFFLINE')", [pc, owner]);
    await db.query("insert into nrc_cloud_credentials(owner_id,source_account_id,encrypted_credentials) values ($1,'a','fixture')", [owner]);
    await db.query(`insert into nrc_sync_schedules(owner_id,source_account_id,label,enabled,run_time,created_at,updated_at)
      select $1,'a',label,enabled,'00:00',now()-interval '4 days',now()-interval '4 days'
      from (values ('evening',true),('paused',false)) f(label,enabled)`, [owner]);
    await db.exec(migration("20261212043828_recover_collection_schedule_slots"));
    await db.exec(migration("20261212051055_previous_week_morning_review"));
    await db.exec(migration("20261212070500_closing_sub_ranks"));
    await db.exec(migration("20261216100000_manual_closing_review"));
    await db.exec(migration("20261216120000_closing_main_ranks"));
    assert.equal(await enqueue(),1);
    assert.equal(await enqueue(),0);
    let [job] = await rows("select * from nrc_sync_jobs");
    assert.equal(job.scheduled_slots.length,4);
    assert(job.scheduled_slots.every(s => s.label === "evening"));
    assert.equal(new Set(job.scheduled_slots.map(s => s.at)).size,4);
    assert.equal(job.status,"QUEUED");
    assert.equal((await rows("select enqueue_due_nrc_sync_schedules($1) as n",[pc]))[0].n,0);
    await db.exec("update nrc_sync_schedules set enabled=true where label='paused'");
    assert.equal(await enqueue(),0, "reenabling must not replay paused slots");
    await db.exec(`update nrc_sync_schedules set active_since=now()-interval '2 days' where label='paused'`);
    assert.equal(await enqueue(),0, "an existing waiting job absorbs additional due slots");
    [job] = await rows("select * from nrc_sync_jobs");
    assert.equal(job.scheduled_slots.length,6);
    assert.equal((await rows("select count(distinct last_job_id)::int as n from nrc_sync_schedules"))[0].n,1);
    const worker = "pc-pool:" + owner + ":" + pc;
    assert.equal((await rows("select id from claim_cloud_sync_job($1)",[worker]))[0].id,job.id);
    await rows("select start_pc_sync_job($1,$2,$3)",[owner,pc,job.id]);
    const actual = new Date().toISOString();
    const payload = {sourceAccountId:"a",collectorVersion:"fixture",members:[],collectedAt:actual};
    await rows("select complete_pc_sync_job($1,$2,$3,$4::jsonb,'')",[owner,pc,job.id,JSON.stringify(payload)]);
    assert.equal((await rows("select collected_at from nrc_sync_snapshots"))[0].collected_at.toISOString(),actual);
    assert.equal((await rows("select status from nrc_sync_jobs"))[0].status,"SUCCESS");
    assert((await rows("select nrc_next_run(s)>now() as future from nrc_sync_schedules s")).every(s=>s.future));
    const [calendar] = await rows(`select nrc_schedule_matches('monthly',null,array[-1]::smallint[],'2028-02-29') as leap,
      nrc_schedule_matches('weekly',1::smallint,'{}','2026-12-14') as monday,
      nrc_schedule_matches('monthly',null,array[1,9,16,24]::smallint[],'2026-12-15') as other`);
    assert.deepEqual(calendar,{leap:true,monday:true,other:false});
    await db.exec("update nrc_sync_schedules set enabled=false");
    await db.query(`insert into nrc_sync_schedules(owner_id,source_account_id,label,run_time,frequency,month_days,verify_previous_week)
      values($1,'a','review','09:00','monthly','{1,9,16,24}',true)`,[owner]);
    await db.exec("update nrc_sync_schedules set active_since=now()-interval '36 days' where verify_previous_week");
    assert.equal(await enqueue(),1);
    const [waiting] = await rows("select * from nrc_sync_jobs where status='QUEUED'");
    assert(waiting.scheduled_slots.length>=4);
    assert(waiting.scheduled_slots.every(slot => slot.closing_date && new Date(slot.at).getUTCHours()===0));
    assert.equal((await rows("select id from claim_cloud_sync_job($1)",[worker])).length,0);
    assert.equal((await rows("select id from claim_nrc_sync_job($1)",[pc])).length,0);
    await db.query("update nrc_sync_devices set collector_version='20261212-closing-1' where id=$1",[pc]);
    assert.equal((await rows("select id from claim_cloud_sync_job($1)",[worker])).length,0);
    await db.query("update nrc_sync_devices set collector_version='20261216-session-1' where id=$1",[pc]);
    assert.equal((await rows("select id from claim_cloud_sync_job($1)",[worker])).length,0, "collectors before 20261217 cannot read main ranks");
    await db.query("update nrc_sync_devices set collector_version='20261217-session-1' where id=$1",[pc]);
    assert.equal((await rows("select id from claim_cloud_sync_job($1)",[worker]))[0].id,waiting.id);
    await rows("select start_pc_sync_job($1,$2,$3)",[owner,pc,waiting.id]);
    const [leased] = await rows("select pc_job_closing_dates($1,$2)::text[] as dates",[pc,waiting.id]);
    assert.equal(leased.dates.length,waiting.scheduled_slots.length);
    const complete = data => rows("select complete_pc_sync_job($1,$2,$3,$4::jsonb,'')",[owner,pc,waiting.id,JSON.stringify(data)]);
    const reviewed = {...payload,rstLst:[{userId:"12345"}],closingReviews:leased.dates.map(closingDate=>({
      closingDate,checkedAt:new Date().toISOString(),rank:"RD",certified:"DD",realLines:6,totalLines:6,mainRanks:[{memberNo:"12345",rank:"RD",certified:"DD"},{memberNo:"54321",rank:"GD",certified:"GD"}],subRanks:[{memberNo:"12346",rank:"GD",certified:"RD"},{memberNo:"12347",rank:"DT",certified:"GD"}]}))};
    await assert.rejects(complete({...reviewed,closingReviews:[]}));
    assert.equal((await rows("select status from nrc_sync_jobs where id=$1",[waiting.id]))[0].status,"RUNNING");
    await assert.rejects(complete({...reviewed,closingReviews:reviewed.closingReviews.map(r=>({...r,subRanks:[{memberNo:"12345",rank:"ED",certified:"ED"}]}))}));
    await complete(reviewed);
    await complete(reviewed);
    const saved = await rows("select rank_name,certified_rank,real_lines,sub_ranks from nrc_closing_reviews");
    assert.deepEqual(saved[0].sub_ranks,reviewed.closingReviews[0].subRanks);
    assert.equal(saved.length,leased.dates.length);
    assert(saved.every(r=>r.rank_name==="RD" && r.certified_rank==="DD" && r.real_lines===6));
    const mainRanks = await rows("select closing_date,member_no,rank_name from nrc_closing_ranks order by 1,2");
    assert.equal(mainRanks.length,leased.dates.length*2);
    assert(mainRanks.some(r=>r.member_no==="12345" && r.rank_name==="RD") && mainRanks.some(r=>r.member_no==="54321" && r.rank_name==="GD"));
    // 지난 마감일 전회차 다시 확인: 마감일만, 중복 요청은 같은 작업, 직급 수정 수집기(20261216 이상)만 가져간다.
    await db.exec("update nrc_sync_jobs set status='SUCCESS' where status in ('QUEUED','CLAIMED','RUNNING')");
    const closingDays = [];
    for (let back = 2; back < 40; back++) {
      const d = new Date(Date.now() - back * 864e5), next = new Date(d.getTime() + 864e5);
      const day = Number(new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Seoul", day: "numeric"}).format(d));
      const nextDay = Number(new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Seoul", day: "numeric"}).format(next));
      if ([8, 15, 23].includes(day) || nextDay === 1) { closingDays.push(new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Seoul"}).format(d)); break; }
    }
    const [closing] = closingDays;
    const [{request_closing_review: manual}] = await rows("select request_closing_review('a',$1::date)",[closing]);
    const [{request_closing_review: again}] = await rows("select request_closing_review('a',$1::date)",[closing]);
    assert.equal(again, manual);
    await assert.rejects(rows("select request_closing_review('a','2026-12-14')"));
    await assert.rejects(rows("select request_closing_review('zzz',$1::date)",[closing]));
    await db.query("update nrc_sync_devices set collector_version='20261213-session-1' where id=$1",[pc]);
    assert.equal((await rows("select id from claim_cloud_sync_job($1)",[worker])).length,0);
    await db.query("update nrc_sync_devices set collector_version='20261217-session-1' where id=$1",[pc]);
    assert.equal((await rows("select id from claim_cloud_sync_job($1)",[worker]))[0].id,manual);
    await rows("select start_pc_sync_job($1,$2,$3)",[owner,pc,manual]);
    const [manualDates] = await rows("select pc_job_closing_dates($1,$2)::text[] as dates",[pc,manual]);
    assert.deepEqual(manualDates.dates,[closing]);
    console.log("Passed missed slots, merged waiting job, paused schedule, idempotent polling, actual snapshot time, calendar and next run");
  } finally { await db.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
