begin;
-- Upgrade existing V1–V5 installation; preserve records.
create table if not exists public.booking_cancellations (
 id bigint generated always as identity primary key, booking_id bigint not null unique,
 day date not null, s int not null, e int not null, nick text not null, reason text not null,
 cancel_reason text not null, cancelled_at timestamptz not null default now());
alter table public.bookings add column if not exists lookup_token uuid not null default gen_random_uuid();
alter table public.booking_cancellations add column if not exists lookup_token uuid not null default gen_random_uuid();
create unique index if not exists bookings_lookup_token on public.bookings(lookup_token);
create unique index if not exists cancellations_lookup_token on public.booking_cancellations(lookup_token);

update public.bookings set lookup_token=gen_random_uuid() where lookup_token is null;
update public.booking_cancellations set lookup_token=gen_random_uuid() where lookup_token is null;
alter table public.bookings alter column lookup_token set default gen_random_uuid(), alter column lookup_token set not null;
alter table public.booking_cancellations alter column lookup_token set default gen_random_uuid(), alter column lookup_token set not null;
alter table public.booking_cancellations enable row level security;
revoke all on public.booking_cancellations,public.bookings,public.windows,public.days,public.owner_config from public,anon,authenticated;
create or replace function public.is_owner() returns boolean language sql stable security definer set search_path='' as $$ select exists(select 1 from public.owner_config where lower(email)=lower(auth.jwt()->>'email')) $$;
revoke all on function public.is_owner() from public,anon,authenticated;
do $$ declare c record; begin
 for c in select conname from pg_constraint where conrelid='public.bookings'::regclass and contype='c' and (pg_get_constraintdef(oid) like '%1440%' or conname='booking_v5_bounds') loop
 execute format('alter table public.bookings drop constraint %I',c.conname); end loop;
end $$;
alter table public.bookings add constraint booking_v5_bounds check(s>=0 and s<1440 and s%30=0 and e%30=0 and e-s between 30 and 4320);
-- One transaction lock for every schedule mutation, including legacy clients.
create or replace function public.change_schedule(p_action text,p_day date,p_s int default 0,p_e int default 0,p_nick text default '',p_reason text default '',p_id bigint default 0)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(58390215);
 if p_action='book' then raise exception '请刷新网页使用新版预约'; end if;
 if not public.is_owner() then raise exception '没有管理权限'; end if;
 if p_day is null then raise exception '请选择日期'; end if;
 if p_action='open' then
 if p_s is null or p_e is null or p_s<0 or p_e>1440 or p_s>=p_e or p_s%30<>0 or p_e%30<>0 or p_day<(now() at time zone 'Asia/Taipei')::date or p_day>(now() at time zone 'Asia/Taipei')::date+365 then raise exception '时间无效'; end if;
 if exists(select 1 from public.windows where day=p_day and s<p_e and e>p_s) then raise exception '开放时段不能重叠'; end if;
 insert into public.windows(day,s,e) values(p_day,p_s,p_e);
 elsif p_action='close' then
 if exists(select 1 from public.windows w join public.bookings b on b.day::timestamp+make_interval(mins=>b.s)<w.day::timestamp+make_interval(mins=>w.e) and b.day::timestamp+make_interval(mins=>b.e)>w.day::timestamp+make_interval(mins=>w.s) where w.day=p_day and w.id=p_id) then raise exception '请先处理该时段内的预约'; end if;
 delete from public.windows where day=p_day and id=p_id;
 else raise exception '请使用新版取消功能'; end if;
end $$;
create or replace function public.book_with_token(p_day date,p_s int,p_e int,p_nick text,p_reason text,p_token uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare t timestamp; finish timestamp; a timestamp; d date; m int;
begin
 perform pg_advisory_xact_lock(58390215);
 if p_day is null or p_s is null or p_e is null or p_token is null or p_s<0 or p_s>=1440 or p_s%30<>0 or p_e%30<>0 or p_e-p_s not between 30 and 4320 or p_nick is null or p_reason is null or length(trim(p_nick)) not between 1 and 40 or length(trim(p_reason)) not between 1 and 300 then raise exception '请检查预约信息'; end if;
 t:=p_day::timestamp+make_interval(mins=>p_s); finish:=p_day::timestamp+make_interval(mins=>p_e);
 if t<=now() at time zone 'Asia/Taipei' or finish>((now() at time zone 'Asia/Taipei')::date+366)::timestamp then raise exception '日期超出范围'; end if;
 if exists(select 1 from public.bookings where lookup_token=p_token) or exists(select 1 from public.booking_cancellations where lookup_token=p_token) then raise exception '凭证已使用'; end if;
 if exists(select 1 from public.bookings b where b.day::timestamp+make_interval(mins=>b.s)<finish and b.day::timestamp+make_interval(mins=>b.e)>t) then raise exception '该时段已被预约'; end if;
 for a in select generate_series(t,finish-interval '30 minutes',interval '30 minutes') loop
 d:=a::date; m:=extract(hour from a)::int*60+extract(minute from a)::int;
 if not exists(select 1 from public.windows w where w.day=d and w.s<=m and w.e>=m+30) then raise exception '预约期间存在未开放时间'; end if;
 end loop;
 insert into public.bookings(day,s,e,nick,reason,lookup_token) values(p_day,p_s,p_e,trim(p_nick),trim(p_reason),p_token);
 return p_token;
end $$;
create or replace function public.cancel_with_reason(p_day date,p_id bigint,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(58390215);
 if not public.is_owner() then raise exception '没有管理权限'; end if;
 if p_reason is null or length(trim(p_reason)) not between 1 and 300 then raise exception '请填写取消原因'; end if;
 insert into public.booking_cancellations(booking_id,day,s,e,nick,reason,cancel_reason,lookup_token)
 select id,day,s,e,nick,reason,trim(p_reason),lookup_token from public.bookings where day=p_day and id=p_id and day::timestamp+make_interval(mins=>s)>now() at time zone 'Asia/Taipei';
 if not found then raise exception '预约不存在或已开始'; end if;
 delete from public.bookings where day=p_day and id=p_id;
end $$;
create or replace function public.schedule(p_day date)
returns jsonb language sql stable security definer set search_path='' as $$
select jsonb_build_object('owner',public.is_owner(),'windows',coalesce((select jsonb_agg(jsonb_build_object('id',id,'s',s,'e',e) order by s) from public.windows where day=p_day),'[]'::jsonb),'bookings',coalesce((select jsonb_agg(case when public.is_owner() then jsonb_build_object('id',id,'day',day,'original_s',s,'original_e',e,'s',greatest(0,s+(day-p_day)*1440),'e',least(1440,e+(day-p_day)*1440),'nick',nick,'reason',reason) else jsonb_build_object('s',greatest(0,s+(day-p_day)*1440),'e',least(1440,e+(day-p_day)*1440)) end order by day,s) from public.bookings where day<=p_day and day>=p_day-3 and s+(day-p_day)*1440<1440 and e+(day-p_day)*1440>0),'[]'::jsonb)) $$;
create or replace function public.lookup_booking(p_token uuid)
returns jsonb language sql stable security definer set search_path='' as $$
select coalesce(
 (select jsonb_build_object('status','confirmed','day',day,'s',s,'e',e,'nick',nick,'reason',reason) from public.bookings where lookup_token=p_token),
 (select jsonb_build_object('status','cancelled','day',day,'s',s,'e',e,'nick',nick,'reason',reason,'cancel_reason',cancel_reason,'cancelled_at',cancelled_at) from public.booking_cancellations where lookup_token=p_token)
);
$$;
-- Do not expose tokens in administrator history responses either.
create or replace function public.cancellation_history(p_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not public.is_owner() then raise exception '没有管理权限'; end if;
 return coalesce((select jsonb_agg(to_jsonb(c)-'lookup_token' order by s) from public.booking_cancellations c where day=p_day),'[]'::jsonb);
end $$;
revoke all on function public.book_with_token(date,int,int,text,text,uuid),public.lookup_booking(uuid) from public,anon,authenticated;
grant execute on function public.book_with_token(date,int,int,text,text,uuid),public.lookup_booking(uuid) to anon,authenticated;
revoke all on function public.cancel_with_reason(date,bigint,text),public.cancellation_history(date) from public,anon;
grant execute on function public.cancel_with_reason(date,bigint,text),public.cancellation_history(date) to authenticated;

revoke all on function public.schedule(date),public.change_schedule(text,date,int,int,text,text,bigint) from public,anon,authenticated;
grant execute on function public.schedule(date),public.change_schedule(text,date,int,int,text,text,bigint) to anon,authenticated;
create or replace function public.open_range(p_start_day date,p_start int,p_end_day date,p_end int) returns void language plpgsql security definer set search_path='' as $$
declare d date; a int; b int;
begin
 perform pg_advisory_xact_lock(58390215);
 if not public.is_owner() then raise exception '没有管理权限'; end if;
 if p_start_day is null or p_end_day is null or p_start is null or p_end is null or p_start not between 0 and 1410 or p_end not between 0 and 1440 or p_start%30<>0 or p_end%30<>0 or p_start_day<(now() at time zone 'Asia/Taipei')::date or p_end_day>(now() at time zone 'Asia/Taipei')::date+365 or p_end_day-p_start_day not between 0 and 30 or (p_end_day-p_start_day)*1440+p_end<=p_start then raise exception '批量开放时间无效（最多31个日期）'; end if;
 for d in select p_start_day+i from generate_series(0,p_end_day-p_start_day) i loop
 a:=case when d=p_start_day then p_start else 0 end; b:=case when d=p_end_day then p_end else 1440 end;
 if a<b then
 if exists(select 1 from public.windows where day=d and s<b and e>a) then raise exception '批量开放与已有时段重叠，请调整后重试'; end if;
 insert into public.windows(day,s,e) values(d,a,b);
 end if;
 end loop;
end $$;
revoke all on function public.open_range(date,int,date,int) from public,anon,authenticated;
grant execute on function public.open_range(date,int,date,int) to authenticated;
create or replace function public.booking_health() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare missing text[]:=array[]::text[]; f text;
begin
 if not public.is_owner() then raise exception '没有管理权限'; end if;
 foreach f in array array['public.schedule(date)','public.change_schedule(text,date,integer,integer,text,text,bigint)','public.book_with_token(date,integer,integer,text,text,uuid)','public.cancel_with_reason(date,bigint,text)','public.cancellation_history(date)','public.lookup_booking(uuid)','public.open_range(date,integer,date,integer)'] loop
 if to_regprocedure(f) is null then missing:=array_append(missing,f); end if;
 end loop;
 if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='bookings' and column_name='lookup_token') then missing:=array_append(missing,'预约凭证字段'); end if;
 if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='booking_cancellations' and column_name='lookup_token') then missing:=array_append(missing,'取消凭证字段'); end if;
 return jsonb_build_object('version',6,'ok',cardinality(missing)=0,'missing',missing);
end $$;
revoke all on function public.booking_health() from public,anon,authenticated;
grant execute on function public.booking_health() to authenticated;
notify pgrst, 'reload schema';
commit;
