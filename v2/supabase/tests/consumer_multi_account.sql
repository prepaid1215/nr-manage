begin;
do $$
declare
  owner uuid; device uuid:=gen_random_uuid(); other_device uuid:=gen_random_uuid();
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  first_job uuid:=gen_random_uuid(); second_job uuid:=gen_random_uuid(); claimed uuid;
  source_a text:='fixture-a-'||a; source_b text:='fixture-b-'||b;
  line jsonb:=jsonb_build_object('전화번호','fixture-line','구분','K망_선불','잔액','-','회선상태','사용');
  kt_lines jsonb; lg_lines jsonb; body jsonb;
begin
  select user_id into owner from public.app_admins limit 1;
  assert owner is not null;
  assert not has_table_privilege('authenticated','public.nrc_consumer_accounts','select');
  assert not has_function_privilege('authenticated','public.claim_nrc_consumer_batch(uuid,uuid)','execute');
  insert into public.nrc_sync_devices(id,owner_id,device_name,source_account_id) values
    (device,owner,'Fixture PC A',source_a),(other_device,owner,'Fixture PC B',source_a);
  insert into public.nrc_consumer_accounts(id,owner_id,source_account_id,seller_name,encrypted_credentials) values
    (a,owner,source_a,'Fixture Seller A','fixture-only'),(b,owner,source_b,'Fixture Seller B','fixture-only');
  assert (public.queue_nrc_consumer_batch(owner,first_job,device)->>'id')::uuid=first_job;
  assert (public.queue_nrc_consumer_batch(owner,gen_random_uuid(),device)->>'id')::uuid=first_job;
  assert not exists(select 1 from public.claim_nrc_consumer_batch(owner,other_device));
  select id into claimed from public.claim_nrc_consumer_batch(owner,device);
  assert claimed=first_job;
  kt_lines:=jsonb_build_object('KT망',jsonb_build_array(line),'LG망','[]'::jsonb);
  lg_lines:=jsonb_build_object('KT망','[]'::jsonb,'LG망',jsonb_build_array(line));
  body:=jsonb_build_object(a,jsonb_build_object('lines',kt_lines),b,jsonb_build_object('lines',lg_lines));
  assert public.complete_nrc_consumer_batch(owner,device,first_job,body)->>'status'='SUCCESS';
  assert (select count(*) from public.nrc_consumer_lines where owner_id=owner and source_account_id in (source_a,source_b))=2;
  assert (select last_kt=1 and last_lg=0 from public.nrc_consumer_accounts where id=a);
  assert (select last_kt=0 and last_lg=1 from public.nrc_consumer_accounts where id=b);
  assert public.complete_nrc_consumer_batch(owner,device,first_job,body)->>'status'='SUCCESS';
  assert (public.queue_nrc_consumer_batch(owner,second_job,device)->>'id')::uuid=second_job;
  select id into claimed from public.claim_nrc_consumer_batch(owner,device);
  assert claimed=second_job;
  lg_lines:=jsonb_build_object('KT망','[]'::jsonb,'LG망',jsonb_build_array(line||jsonb_build_object('회선상태','정지')));
  body:=jsonb_build_object(a,jsonb_build_object('error','LOGIN_FAILED'),b,jsonb_build_object('lines',lg_lines));
  assert public.complete_nrc_consumer_batch(owner,device,second_job,body)->>'status'='PARTIAL';
  assert (select last_kt=1 and last_lg=0 from public.nrc_consumer_accounts where id=a);
  assert (select results->a::text->>'error'='LOGIN_FAILED' and results->b::text->>'lg'='1'
    from public.nrc_consumer_batches where id=second_job);
  assert (select count(*) from public.nrc_consumer_line_history where owner_id=owner and source_account_id=source_b)=1;
  assert not exists(select 1 from public.nrc_consumer_line_history where owner_id=owner and source_account_id=source_a);
end $$;
rollback;
