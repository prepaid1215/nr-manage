-- Dedicated consumer account collection. Sales jobs and historical lines retain their existing keys.
begin;

create table if not exists public.nrc_consumer_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  source_account_id text not null,
  seller_name text not null check (char_length(seller_name) between 1 and 80),
  encrypted_credentials text,
  updated_at timestamptz not null default now(),
  last_collected_at timestamptz,
  last_kt integer,
  last_lg integer,
  unique(owner_id, source_account_id)
);
create table if not exists public.nrc_consumer_batches (
  id uuid primary key,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  account_ids uuid[] not null check (cardinality(account_ids) between 1 and 10),
  preferred_device uuid,
  claimed_device uuid,
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  status text not null default 'QUEUED' check (status in ('QUEUED','RUNNING','SUCCESS','PARTIAL','ERROR')),
  results jsonb not null default '{}'::jsonb
);
create unique index if not exists nrc_consumer_batch_single_active
  on public.nrc_consumer_batches(owner_id) where status in ('QUEUED','RUNNING');
create index if not exists nrc_consumer_batches_owner_requested on public.nrc_consumer_batches(owner_id,requested_at desc);

alter table public.nrc_consumer_accounts enable row level security;
alter table public.nrc_consumer_batches enable row level security;
revoke all on public.nrc_consumer_accounts,public.nrc_consumer_batches from public,anon,authenticated;
grant select,insert,update on public.nrc_consumer_accounts,public.nrc_consumer_batches to service_role;

create or replace function public.queue_nrc_consumer_batch(p_owner uuid,p_job uuid,p_preferred uuid)
returns jsonb language plpgsql set search_path=public as $$
declare ids uuid[]; active_id uuid;
begin
  if not exists(select 1 from public.app_admins where user_id=p_owner) then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner::text,0));
  -- An interrupted request may be retried with the same id, without another login.
  if exists(select 1 from nrc_consumer_batches where id=p_job and owner_id=p_owner) then
    return jsonb_build_object('id',p_job);
  end if;
  update nrc_consumer_batches set status='ERROR',completed_at=now()
    where owner_id=p_owner and status in ('RUNNING','QUEUED')
      and coalesce(started_at,requested_at)<now()-interval '45 minutes';
  select id into active_id from nrc_consumer_batches
    where owner_id=p_owner and status in ('QUEUED','RUNNING');
  if active_id is not null then return jsonb_build_object('id',active_id); end if;
  select array_agg(id order by seller_name,id) into ids
    from nrc_consumer_accounts where owner_id=p_owner and encrypted_credentials is not null;
  if ids is null then return jsonb_build_object('code','NO_ACCOUNTS'); end if;
  if cardinality(ids)>10 then return jsonb_build_object('code','TOO_MANY_ACCOUNTS'); end if;
  if not exists(select 1 from nrc_sync_devices where id=p_preferred and owner_id=p_owner and revoked_at is null) then
    p_preferred:=null;
  end if;
  insert into nrc_consumer_batches(id,owner_id,account_ids,preferred_device)
    values(p_job,p_owner,ids,p_preferred);
  return jsonb_build_object('id',p_job);
end; $$;

create or replace function public.claim_nrc_consumer_batch(p_owner uuid,p_device uuid)
returns setof public.nrc_consumer_batches language plpgsql set search_path=public as $$
declare job uuid;
begin
  if not exists(select 1 from app_admins where user_id=p_owner) or not exists(
    select 1 from nrc_sync_devices where id=p_device and owner_id=p_owner and revoked_at is null
  ) then return; end if;
  select id into job from nrc_consumer_batches
    where owner_id=p_owner and status='QUEUED' and requested_at>=now()-interval '45 minutes'
      and (preferred_device is null or preferred_device=p_device or requested_at<=now()-interval '15 seconds')
    order by requested_at for update skip locked limit 1;
  return query update nrc_consumer_batches set status='RUNNING',claimed_device=p_device,started_at=now()
    where id=job returning *;
end; $$;

-- The existing key (owner_id, source_account_id, phone_number, category) already separates sellers.
create or replace function public.write_nrc_consumer_rows(p_owner uuid,p_source text,p_lines jsonb,p_stamp timestamptz)
returns void language plpgsql set search_path=public as $$
declare network_key text; network_name text; line jsonb; phone text; category_value text;
  balance_value text; fee_text text; plan_value text;
begin
  foreach network_key in array array['KT망','LG망'] loop
    network_name := case network_key when 'KT망' then 'KT' else 'LG' end;
    for line in select value from jsonb_array_elements(p_lines->network_key) loop
      phone := nullif(btrim(coalesce(line->>'전화번호','')),'');
      category_value := nullif(btrim(coalesce(line->>'구분','')),'');
      if phone is null or category_value is null then continue; end if;
      balance_value := nullif(regexp_replace(coalesce(line->>'잔액',''),'[^0-9.-]','','g'),'');
      plan_value := btrim(coalesce(line->>'요금제',''));
      fee_text := substring(plan_value from '([0-9][0-9,]*)[[:space:]]*원');
      insert into nrc_consumer_lines as saved
        (owner_id,source_account_id,network,member_no,category,phone_number,consumer_name,
         registered_on,balance_amount,balance_text,plan_name,plan_monthly_fee,line_status,content,last_collected_at,updated_at)
      values (p_owner,p_source,network_name,btrim(coalesce(line->>'회원번호','')),category_value,phone,
        btrim(coalesce(line->>'소비자이름','')),btrim(coalesce(line->>'등록일자','')),
        case when balance_value ~ '^-?[0-9]+([.][0-9]+)?$' then balance_value::numeric end,
        btrim(coalesce(line->>'잔액','')),plan_value,
        case when fee_text is not null then replace(fee_text,',','')::numeric end,
        btrim(coalesce(line->>'회선상태','')),btrim(coalesce(line->>'내용','')),p_stamp,p_stamp)
      on conflict (owner_id,source_account_id,phone_number,category) do update set
        network=excluded.network,member_no=excluded.member_no,consumer_name=excluded.consumer_name,
        registered_on=excluded.registered_on,balance_amount=excluded.balance_amount,
        balance_text=excluded.balance_text,plan_name=excluded.plan_name,plan_monthly_fee=excluded.plan_monthly_fee,
        line_status=excluded.line_status,content=excluded.content,last_collected_at=excluded.last_collected_at,
        updated_at=excluded.updated_at where saved.last_collected_at<=excluded.last_collected_at;
    end loop;
  end loop;
end; $$;

create or replace function public.complete_nrc_consumer_batch(p_owner uuid,p_device uuid,p_job uuid,p_items jsonb)
returns jsonb language plpgsql set search_path=public as $$
declare j nrc_consumer_batches%rowtype; a nrc_consumer_accounts%rowtype; aid uuid; item jsonb;
  lines jsonb; report jsonb:='{}'; succeeded int:=0; kt int; lg int; code text; stamp timestamptz:=now();
begin
  select * into j from nrc_consumer_batches
    where id=p_job and owner_id=p_owner and claimed_device=p_device for update;
  if not found or not exists(select 1 from app_admins where user_id=p_owner) or not exists(
    select 1 from nrc_sync_devices where id=p_device and owner_id=p_owner and revoked_at is null
  ) then raise insufficient_privilege; end if;
  if j.status in ('SUCCESS','PARTIAL','ERROR') then return jsonb_build_object('ok',true,'status',j.status); end if;
  if j.status<>'RUNNING' then raise insufficient_privilege; end if;
  foreach aid in array j.account_ids loop
    select * into a from nrc_consumer_accounts where id=aid and owner_id=p_owner for update;
    item:=p_items->aid::text;
    code:=item->>'error';
    if not found or a.encrypted_credentials is null then code:='ACCOUNT_REMOVED'; end if;
    if code is null then
      begin
        lines:=item->'lines';
        if jsonb_typeof(lines->'KT망') is distinct from 'array'
          or jsonb_typeof(lines->'LG망') is distinct from 'array' then raise invalid_parameter_value; end if;
        kt:=jsonb_array_length(lines->'KT망');
        lg:=jsonb_array_length(lines->'LG망');
        if greatest(kt,lg)>5000 or kt+lg<>(
          select count(distinct (btrim(r->>'전화번호'),btrim(r->>'구분')))
            from jsonb_array_elements((lines->'KT망')||(lines->'LG망')) r
            where nullif(btrim(r->>'전화번호'),'') is not null and nullif(btrim(r->>'구분'),'') is not null
        ) then raise invalid_parameter_value; end if;
        perform write_nrc_consumer_rows(p_owner,a.source_account_id,lines,stamp);
        update nrc_consumer_accounts set last_collected_at=stamp,last_kt=kt,last_lg=lg where id=aid;
        report:=report||jsonb_build_object(aid,jsonb_build_object('kt',kt,'lg',lg,'collectedAt',stamp));
        succeeded:=succeeded+1;
      exception when others then
        code:='SAVE_FAILED';
      end;
    end if;
    if code is not null then
      if code not in ('LOGIN_FAILED','READ_FAILED','ACCOUNT_REMOVED','CREDENTIALS_UNAVAILABLE','SAVE_FAILED') then
        code:='READ_FAILED';
      end if;
      report:=report||jsonb_build_object(aid,jsonb_build_object('error',code));
    end if;
  end loop;
  update nrc_consumer_batches set status=case when succeeded=0 then 'ERROR'
      when succeeded=cardinality(j.account_ids) then 'SUCCESS' else 'PARTIAL' end,
    results=report,completed_at=stamp where id=p_job returning status into j.status;
  return jsonb_build_object('ok',true,'status',j.status);
end; $$;

revoke all on function public.queue_nrc_consumer_batch(uuid,uuid,uuid),
  public.claim_nrc_consumer_batch(uuid,uuid),public.write_nrc_consumer_rows(uuid,text,jsonb,timestamptz),
  public.complete_nrc_consumer_batch(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.queue_nrc_consumer_batch(uuid,uuid,uuid),public.claim_nrc_consumer_batch(uuid,uuid),
  public.complete_nrc_consumer_batch(uuid,uuid,uuid,jsonb) to service_role;
grant execute on function public.write_nrc_consumer_rows(uuid,text,jsonb,timestamptz) to service_role;

notify pgrst,'reload schema';
commit;
