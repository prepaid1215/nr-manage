begin;

alter table public.nrc_sync_jobs add column if not exists scheduled_slots jsonb;
alter table public.nrc_sync_schedules add column if not exists active_since timestamptz;

-- Preserve the activation boundary even if an older client edits or re-enables a schedule.
create or replace function public.nrc_schedule_activation() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.active_since := now();
  elsif row(new.enabled,new.run_time,new.frequency,new.weekday,new.month_days,new.timezone,new.source_account_id)
        is distinct from row(old.enabled,old.run_time,old.frequency,old.weekday,old.month_days,old.timezone,old.source_account_id) then
    new.active_since := now();
  end if;
  return new;
end; $$;
create or replace trigger nrc_schedule_activation before insert or update of
  enabled,run_time,frequency,weekday,month_days,timezone,source_account_id on public.nrc_sync_schedules
for each row execute function public.nrc_schedule_activation();

create or replace function public.nrc_schedule_matches(freq text, dow smallint, days smallint[], d date)
returns boolean language sql immutable set search_path = public as $$
  select case freq when 'weekly' then extract(dow from d)::int = dow
    when 'monthly' then extract(day from d)::int = any(days)
      or (-1 = any(days) and extract(day from d + 1) = 1)
    else true end;
$$;

-- PostgREST computed field; use the same calendar rule for the next label and the actual queue.
create or replace function public.nrc_next_run(s public.nrc_sync_schedules)
returns timestamptz language sql stable set search_path = public as $$
  select (d + s.run_time) at time zone s.timezone
  from (select (now() at time zone s.timezone)::date + n as d from generate_series(0, 62) n) dates
  where s.enabled and (s.last_enqueued_on is null or d > s.last_enqueued_on)
    and public.nrc_schedule_matches(s.frequency,s.weekday,s.month_days,d)
    and (d + s.run_time) at time zone s.timezone > now()
  order by d limit 1;
$$;

-- Adopt identifiable scheduled jobs that were already waiting when the upgrade was applied.
update public.nrc_sync_jobs j set scheduled_slots = existing.slots
from (
  select last_job_id, jsonb_agg(jsonb_build_object('schedule_id',id,'label',label,
      'at',(last_enqueued_on + run_time) at time zone timezone) order by id) slots
  from public.nrc_sync_schedules where last_job_id is not null and last_enqueued_on is not null
  group by last_job_id
) existing
where j.id = existing.last_job_id and j.status = 'QUEUED' and j.scheduled_slots is null;

-- Both the cloud clock and the collector heartbeat use this transaction.
create or replace function public.enqueue_nrc_account_schedules(p_owner uuid,p_account text)
returns integer language plpgsql security invoker set search_path = public as $$
declare
  s public.nrc_sync_schedules;
  local_today date; first_day date; last_day date; latest_due date; active_from timestamptz;
  slots jsonb; job uuid; created integer := 0;
begin
  if auth.role() is distinct from 'service_role' and (auth.uid() is distinct from p_owner or not exists (
    select 1 from public.nrc_sync_devices where owner_id=p_owner and source_account_id=p_account and revoked_at is null
  )) then
    raise insufficient_privilege;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_owner::text || ':' || p_account, 0)) then return 0; end if;

  for s in select * from public.nrc_sync_schedules
      where owner_id=p_owner and source_account_id=p_account and enabled
        and (last_enqueued_on is null or last_enqueued_on < (now() at time zone timezone)::date
          - case when (now() at time zone timezone)::time < run_time then 1 else 0 end)
      order by id for update
  loop
    active_from := coalesce(s.active_since, s.updated_at, s.created_at);
    local_today := (now() at time zone s.timezone)::date;
    first_day := greatest((active_from at time zone s.timezone)::date, s.last_enqueued_on + 1);
    last_day := local_today - case when (now() at time zone s.timezone)::time < s.run_time then 1 else 0 end;
    select max(d), jsonb_agg(jsonb_build_object('schedule_id',s.id,'label',s.label,'at',slot_time) order by d)
      into latest_due, slots
    from (select first_day + n as d, ((first_day + n) + s.run_time) at time zone s.timezone as slot_time
          from generate_series(0,last_day-first_day) n) due
    where slot_time >= active_from and slot_time <= now()
      and public.nrc_schedule_matches(s.frequency,s.weekday,s.month_days,d);
    if latest_due is null then continue; end if;

    if job is null then
      select id into job from public.nrc_sync_jobs
      where owner_id=p_owner and source_account_id=p_account and status='QUEUED' and scheduled_slots is not null
      order by requested_at limit 1 for update;
    end if;
    if job is null then
      insert into public.nrc_sync_jobs(owner_id,source_account_id,status,message,scheduled_slots)
        values(p_owner,p_account,'QUEUED','예약 수집 · 승인 PC 대기 중',slots) returning id into job;
      created := 1;
    else
      update public.nrc_sync_jobs set scheduled_slots=scheduled_slots || slots where id=job;
    end if;
    update public.nrc_sync_schedules set last_enqueued_on=latest_due,last_job_id=job,
      active_since=active_from,updated_at=now() where id=s.id;
  end loop;
  return created;
end; $$;
revoke all on function public.enqueue_nrc_account_schedules(uuid,text) from public,anon;
grant execute on function public.enqueue_nrc_account_schedules(uuid,text) to authenticated,service_role;

create or replace function public.enqueue_due_cloud_schedules()
returns integer language plpgsql security definer set search_path = public as $$
declare account record; total integer := 0;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  for account in select distinct s.owner_id,s.source_account_id from public.nrc_sync_schedules s
    join public.nrc_cloud_credentials c using(owner_id,source_account_id)
    where s.enabled and (s.last_enqueued_on is null or s.last_enqueued_on < (now() at time zone s.timezone)::date
      - case when (now() at time zone s.timezone)::time < s.run_time then 1 else 0 end)
    order by s.owner_id,s.source_account_id
  loop
    total := total + public.enqueue_nrc_account_schedules(account.owner_id,account.source_account_id);
  end loop;
  return total;
end; $$;
revoke all on function public.enqueue_due_cloud_schedules() from public,anon,authenticated;
grant execute on function public.enqueue_due_cloud_schedules() to service_role;

create or replace function public.enqueue_due_nrc_sync_schedules(p_device_id uuid)
returns integer language plpgsql security invoker set search_path = public as $$
declare device public.nrc_sync_devices;
begin
  select * into device from public.nrc_sync_devices where id=p_device_id and owner_id=auth.uid() and revoked_at is null;
  if not found then return 0; end if;
  return public.enqueue_nrc_account_schedules(device.owner_id,device.source_account_id);
end; $$;
revoke all on function public.enqueue_due_nrc_sync_schedules(uuid) from public,anon;
grant execute on function public.enqueue_due_nrc_sync_schedules(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
