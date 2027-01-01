-- 소비자 회선 최신값과 잔액·상태 변경 이력 (실행 전후 데이터 삭제 없음)
begin;

create table if not exists public.nrc_consumer_lines (
  owner_id uuid not null references public.profiles(id) on delete cascade,
  source_account_id text not null,
  network text not null check (network in ('KT','LG')),
  member_no text not null default '',
  category text not null,
  phone_number text not null,
  consumer_name text not null default '',
  registered_on text not null default '',
  balance_amount numeric,
  balance_text text not null default '',
  plan_name text not null default '',
  plan_monthly_fee numeric,
  line_status text not null default '',
  content text not null default '',
  last_collected_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id,source_account_id,phone_number,category)
);

create index if not exists nrc_consumer_lines_owner_balance
  on public.nrc_consumer_lines(owner_id,balance_amount,last_collected_at desc);
create index if not exists nrc_consumer_lines_owner_status
  on public.nrc_consumer_lines(owner_id,line_status,last_collected_at desc);

create table if not exists public.nrc_consumer_line_history (
  id bigint generated always as identity primary key,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  source_account_id text not null,
  network text not null check (network in ('KT','LG')),
  phone_number text not null,
  category text not null,
  change_type text not null check (change_type in ('balance','line_status')),
  previous_value text,
  current_value text,
  changed_at timestamptz not null default now()
);

create index if not exists nrc_consumer_line_history_owner_date
  on public.nrc_consumer_line_history(owner_id,changed_at desc);

alter table public.nrc_consumer_lines enable row level security;
alter table public.nrc_consumer_line_history enable row level security;
revoke all on public.nrc_consumer_lines from public,anon,authenticated;
revoke all on public.nrc_consumer_line_history from public,anon,authenticated;
grant select on public.nrc_consumer_lines to authenticated;
grant select on public.nrc_consumer_line_history to authenticated;
grant select,insert,update on public.nrc_consumer_lines to service_role;
grant select,insert on public.nrc_consumer_line_history to service_role;
grant usage,select on sequence public.nrc_consumer_line_history_id_seq to service_role;

drop policy if exists nrc_consumer_lines_read_own on public.nrc_consumer_lines;
create policy nrc_consumer_lines_read_own on public.nrc_consumer_lines
  for select to authenticated using (owner_id=(select auth.uid()));
drop policy if exists nrc_consumer_line_history_read_own on public.nrc_consumer_line_history;
create policy nrc_consumer_line_history_read_own on public.nrc_consumer_line_history
  for select to authenticated using (owner_id=(select auth.uid()));

create or replace function public.nrc_log_consumer_line_changes()
returns trigger language plpgsql set search_path=public as $$
begin
  if old.balance_amount is distinct from new.balance_amount then
    insert into public.nrc_consumer_line_history
      (owner_id,source_account_id,network,phone_number,category,change_type,previous_value,current_value)
    values (new.owner_id,new.source_account_id,new.network,new.phone_number,new.category,
      'balance',old.balance_amount::text,new.balance_amount::text);
  end if;
  if row(old.line_status,old.content) is distinct from row(new.line_status,new.content) then
    insert into public.nrc_consumer_line_history
      (owner_id,source_account_id,network,phone_number,category,change_type,previous_value,current_value)
    values (new.owner_id,new.source_account_id,new.network,new.phone_number,new.category,
      'line_status',concat_ws(' / ',nullif(old.line_status,''),nullif(old.content,'')),
      concat_ws(' / ',nullif(new.line_status,''),nullif(new.content,'')));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_nrc_log_consumer_line_changes on public.nrc_consumer_lines;
create trigger trg_nrc_log_consumer_line_changes
  after update on public.nrc_consumer_lines
  for each row execute function public.nrc_log_consumer_line_changes();

create or replace function public.nrc_save_consumer_lines()
returns trigger language plpgsql set search_path=public as $$
declare
  payload jsonb;
  line jsonb;
  network_key text;
  network_name text;
  phone text;
  category_value text;
  balance_value text;
  fee_text text;
  plan_value text;
  collected_at timestamptz;
begin
  if new.status <> 'SUCCESS' or old.status = 'SUCCESS' then return new; end if;
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;

  select s.payload into payload from public.nrc_sync_snapshots s
   where s.id=new.snapshot_id and s.owner_id=new.owner_id and s.source_account_id=new.source_account_id;
  if payload is null or payload->>'consumerLinesAvailable' <> 'true' then return new; end if;
  if payload->>'sourceAccountId' is distinct from new.source_account_id then return new; end if;
  if jsonb_typeof(payload->'consumerLines') <> 'object' then return new; end if;
  if jsonb_typeof(payload->'consumerLines'->'KT망') <> 'array'
     or jsonb_typeof(payload->'consumerLines'->'LG망') <> 'array' then
    return new;
  end if;
  if jsonb_array_length(payload->'consumerLines'->'KT망') > 5000
     or jsonb_array_length(payload->'consumerLines'->'LG망') > 5000 then
    return new;
  end if;
  collected_at := coalesce(new.completed_at,now());

  foreach network_key in array array['KT망','LG망'] loop
    network_name := case network_key when 'KT망' then 'KT' else 'LG' end;
    for line in select value from jsonb_array_elements(payload->'consumerLines'->network_key) loop
      phone := nullif(btrim(coalesce(line->>'전화번호','')),'');
      category_value := nullif(btrim(coalesce(line->>'구분','')),'');
      if phone is null or category_value is null then continue; end if;

      balance_value := nullif(regexp_replace(coalesce(line->>'잔액',''),'[^0-9.-]','','g'),'');
      plan_value := btrim(coalesce(line->>'요금제',''));
      fee_text := substring(plan_value from '([0-9][0-9,]*)[[:space:]]*원');
      insert into public.nrc_consumer_lines as saved
        (owner_id,source_account_id,network,member_no,category,phone_number,consumer_name,
         registered_on,balance_amount,balance_text,plan_name,plan_monthly_fee,line_status,content,
         last_collected_at,updated_at)
      values
        (new.owner_id,new.source_account_id,network_name,btrim(coalesce(line->>'회원번호','')),category_value,phone,
         btrim(coalesce(line->>'소비자이름','')),btrim(coalesce(line->>'등록일자','')),
         case when balance_value ~ '^-?[0-9]+([.][0-9]+)?$' then balance_value::numeric else null end,
         btrim(coalesce(line->>'잔액','')),plan_value,
         case when fee_text is not null then replace(fee_text,',','')::numeric else null end,
         btrim(coalesce(line->>'회선상태','')),btrim(coalesce(line->>'내용','')),
         collected_at,collected_at)
      on conflict (owner_id,source_account_id,phone_number,category) do update set
        network=excluded.network,member_no=excluded.member_no,consumer_name=excluded.consumer_name,
        registered_on=excluded.registered_on,balance_amount=excluded.balance_amount,
        balance_text=excluded.balance_text,plan_name=excluded.plan_name,
        plan_monthly_fee=excluded.plan_monthly_fee,line_status=excluded.line_status,
        content=excluded.content,last_collected_at=excluded.last_collected_at,updated_at=excluded.updated_at;
    end loop;
  end loop;
  -- 상세 전화번호는 전용 RLS 테이블에만 보관하고 통합 스냅샷에서는 제거한다.
  update public.nrc_sync_snapshots as snapshot
     set payload=snapshot.payload-'consumerLines'-'consumerLinesAvailable'
   where snapshot.id=new.snapshot_id and snapshot.owner_id=new.owner_id
     and snapshot.source_account_id=new.source_account_id;
  return new;
end;
$$;

drop trigger if exists trg_nrc_save_consumer_lines on public.nrc_sync_jobs;
create trigger trg_nrc_save_consumer_lines
  after update of status on public.nrc_sync_jobs
  for each row when (new.status='SUCCESS' and old.status<>'SUCCESS')
  execute function public.nrc_save_consumer_lines();

notify pgrst,'reload schema';
commit;
