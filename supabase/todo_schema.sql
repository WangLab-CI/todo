-- =====================================================================
-- Lab To-do — Supabase schema (https://wanglab-ci.github.io/todo/)
-- Same Supabase project as the paper portal. Run AFTER the portal's
-- supabase/schema.sql (WangLab-CI/paper_database), in Supabase → SQL Editor.
-- Safe to re-run. Upgrades the first version (lists keyed by account) in place.
--
-- Uses the portal's allowlist, profiles, is_member() and is_admin().
-- Each list belongs to a PERSON on the to-do roster (todo_people), who may not
-- have signed in yet. An admin can add a person by email and record items for
-- them; when someone signs in with that email (and is on the allowlist), the
-- list becomes theirs automatically. Members who sign in are added for you.
--
-- Access rules, enforced by Row Level Security:
--   * every lab member can READ every list, except PRIVATE lists: those are
--     visible only to the person, admins, and members given edit access to it;
--   * a member can WRITE (add, edit, tick off) items on their OWN list;
--   * an admin can write on EVERY list, add / archive / remove people, make a
--     list private, and grant a
--     member write access to another person's list (todo_editors);
--   * an item can be deleted by an admin or by the person who created it
--     (on the PI list only by an admin: creators abandon instead);
-- Two SHARED lists (kind 'pi' and 'lab') belong to no one:
--   * PI list: every member can add; only admins and members an admin
--     designated (todo_editors) can tick items complete; the person who added
--     an item (or an admin) can abandon it;
--   * Lab list: every member can add and tick complete.
--   On shared lists, an item's text can be changed by whoever added it, or an admin.
--   * a member can change their own colour and display name; an admin anyone's.
-- =====================================================================

-- ---------------------------------------------------------------------
-- The roster
-- ---------------------------------------------------------------------
create table if not exists public.todo_people (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null default 'person' check (kind in ('person','pi','lab')),
  email       text unique,                           -- person lists only (shared lists have none)
  name        text,                                  -- display name (falls back to profile name / email)
  color       text check (color is null or color ~ '^#[0-9a-f]{6}$'),
  user_id     uuid unique references public.profiles(id) on delete set null,  -- set once they sign in
  active      boolean not null default true,         -- false = archived: off the board for everyone (e.g. alumni)
  private     boolean not null default false,        -- true = only the person, admins and their editors can see it
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);

alter table public.todo_people add column if not exists private boolean not null default false;
alter table public.todo_people add column if not exists description text   -- message shown on a shared list (admins set it)
  check (description is null or length(description) <= 500);
alter table public.todo_people add column if not exists kind text not null default 'person'
  check (kind in ('person','pi','lab'));
alter table public.todo_people alter column email drop not null;
alter table public.todo_people drop constraint if exists todo_people_email_check;
alter table public.todo_people add constraint todo_people_email_check check (
  (kind = 'person' and email is not null and email = lower(btrim(email)) and email like '%_@_%')
  or (kind <> 'person' and email is null));
create unique index if not exists todo_people_one_shared on public.todo_people (kind) where kind <> 'person';

-- Normalise, link to an existing account, and stop members changing anything but colour / name.
create or replace function public.todo_person_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.email := lower(btrim(new.email));
  new.color := lower(new.color);
  if new.kind <> 'person' then new.user_id := null; end if;
  if new.user_id is null and new.email is not null then
    select p.id into new.user_id from public.profiles p
     where p.email = new.email and p.role in ('admin','member') limit 1;
  end if;
  if tg_op = 'UPDATE' and auth.uid() is not null and pg_trigger_depth() = 1 and not public.is_admin()
     and (new.email is distinct from old.email or new.user_id is distinct from old.user_id
          or new.active is distinct from old.active or new.private is distinct from old.private
          or new.kind is distinct from old.kind or new.description is distinct from old.description) then
    raise exception 'Only admins can change email, linked account, archiving, privacy or list messages' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then new.created_at := now(); end if;
  return new;
end $$;

drop trigger if exists todo_people_stamp on public.todo_people;
create trigger todo_people_stamp before insert or update on public.todo_people
  for each row execute function public.todo_person_stamp();

-- Members who sign in (or are approved) join the roster, or claim the row an admin created for their email.
create or replace function public.todo_people_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role in ('admin','member') and coalesce(new.email, '') like '%_@_%' then
    insert into public.todo_people (email, name, user_id, created_by)
    values (lower(new.email), new.full_name, new.id, null)
    on conflict (email) do update
      set user_id = excluded.user_id,
          name    = coalesce(public.todo_people.name, excluded.name);
  end if;
  return new;
end $$;

drop trigger if exists todo_people_sync on public.profiles;
create trigger todo_people_sync after insert or update of role, email on public.profiles
  for each row execute function public.todo_people_sync();

-- Everyone who already has access is on the roster.
insert into public.todo_people (email, name, user_id, created_by)
select lower(p.email), p.full_name, p.id, null from public.profiles p
 where p.role in ('admin','member') and p.email like '%_@_%'
on conflict (email) do update set user_id = excluded.user_id;

-- The two shared lists.
insert into public.todo_people (kind, name, created_by)
select k, n, null from (values ('pi', 'PI list'), ('lab', 'Lab list')) v(k, n)
 where not exists (select 1 from public.todo_people tp where tp.kind = v.k);

-- ---------------------------------------------------------------------
-- Delegated write access and items (created fresh, or upgraded from v1)
-- ---------------------------------------------------------------------
create table if not exists public.todo_editors (
  page_person uuid not null references public.todo_people(id) on delete cascade,
  editor      uuid not null references public.profiles(id) on delete cascade,
  granted_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);

create table if not exists public.todo_items (
  id            uuid primary key default gen_random_uuid(),
  person_id     uuid references public.todo_people(id) on delete cascade,  -- whose list
  title         text not null check (length(btrim(title)) > 0),
  details       text not null default '',
  meeting_date  date not null default current_date,   -- meeting at which it was recorded
  due_date      date,
  done          boolean not null default false,
  done_at       timestamptz,
  done_by       uuid references public.profiles(id) on delete set null,
  created_by    uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.todo_items add column if not exists person_id uuid references public.todo_people(id) on delete cascade;
alter table public.todo_items add column if not exists abandoned boolean not null default false;   -- PI list: withdrawn by whoever added it
alter table public.todo_items add column if not exists abandoned_at timestamptz;
alter table public.todo_items add column if not exists abandoned_by uuid references public.profiles(id) on delete set null;

-- Old policies refer to v1 columns: drop them all now; they are recreated below.
do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
           where schemaname = 'public' and tablename in ('todo_members','todo_editors','todo_items','todo_people') loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- v1 → v2: lists keyed by account (owner_id / page_user) become lists keyed by roster person.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'todo_items' and column_name = 'owner_id') then
    insert into public.todo_people (email, name, user_id, created_by, active)
    select coalesce(nullif(lower(p.email), ''), p.id::text || '@unknown.invalid'), p.full_name, p.id, null,
           p.role in ('admin','member')
      from public.profiles p
     where p.id in (select owner_id from public.todo_items)
    on conflict (email) do update set user_id = excluded.user_id;
    update public.todo_items i set person_id = tp.id
      from public.todo_people tp where tp.user_id = i.owner_id and i.person_id is null;
    alter table public.todo_items drop column owner_id;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'todo_editors' and column_name = 'page_user') then
    alter table public.todo_editors add column if not exists page_person uuid references public.todo_people(id) on delete cascade;
    update public.todo_editors e set page_person = tp.id
      from public.todo_people tp where tp.user_id = e.page_user and e.page_person is null;
    delete from public.todo_editors where page_person is null;
    alter table public.todo_editors drop column page_user;   -- also drops the old primary key
    alter table public.todo_editors alter column page_person set not null;
  end if;
  if to_regclass('public.todo_members') is not null then   -- colours move onto the roster
    execute 'update public.todo_people tp set color = m.color from public.todo_members m
             where tp.user_id = m.user_id and tp.color is null';
    drop table public.todo_members;
  end if;
end $$;

alter table public.todo_items alter column person_id set not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.todo_editors'::regclass and contype = 'p') then
    alter table public.todo_editors add primary key (page_person, editor);
  end if;
end $$;
drop index if exists public.todo_items_owner_idx;
create index if not exists todo_items_person_idx  on public.todo_items (person_id, done);
create index if not exists todo_items_meeting_idx on public.todo_items (meeting_date desc);

-- Can the current user add to / write on this list? Person lists: the person,
-- admins and their editors. Shared lists: every member who can see them
-- (which columns they may change is checked by todo_item_rules()).
drop function if exists public.todo_can_edit(uuid) cascade;
create function public.todo_can_edit(person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or (public.is_member() and exists (
            select 1 from public.todo_people tp
             where tp.id = person
               and (tp.user_id = auth.uid()
                    or exists (select 1 from public.todo_editors e
                                where e.page_person = person and e.editor = auth.uid())
                    or (tp.kind <> 'person' and not tp.private))));
$$;

create or replace function public.todo_list_kind(list uuid) returns text
language sql stable security definer set search_path = public as $$
  select kind from public.todo_people where id = list;
$$;

-- Column rules for shared lists (row-level policies cannot express them).
create or replace function public.todo_item_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  k text := public.todo_list_kind(new.person_id);
  oldk text;
  designated boolean;
begin
  if new.abandoned and k is distinct from 'pi' then
    raise exception 'Only items on the PI list can be abandoned' using errcode = '23514';
  end if;
  if new.abandoned and new.done then
    raise exception 'An abandoned item cannot be marked complete' using errcode = '23514';
  end if;
  if uid is null or public.is_admin() then return new; end if;     -- SQL editor, admins
  designated := exists (select 1 from public.todo_editors e where e.page_person = new.person_id and e.editor = uid);
  if tg_op = 'INSERT' then
    if new.abandoned then raise exception 'A new item cannot be abandoned' using errcode = '42501'; end if;
    if k = 'pi' and new.done and not designated then
      raise exception 'Only people designated by an admin can complete items on the PI list' using errcode = '42501';
    end if;
    return new;
  end if;
  oldk := public.todo_list_kind(old.person_id);
  if (oldk <> 'person' or k <> 'person') and old.created_by is distinct from uid
     and (new.title, new.details, new.due_date, new.meeting_date, new.person_id)
         is distinct from (old.title, old.details, old.due_date, old.meeting_date, old.person_id) then
    raise exception 'On shared lists, only the person who added an item (or an admin) can change it' using errcode = '42501';
  end if;
  if oldk = 'pi' and new.done is distinct from old.done
     and not exists (select 1 from public.todo_editors e where e.page_person = old.person_id and e.editor = uid) then
    raise exception 'Only people designated by an admin can complete items on the PI list' using errcode = '42501';
  end if;
  if new.abandoned is distinct from old.abandoned and old.created_by is distinct from uid then
    raise exception 'Only the person who added an item (or an admin) can abandon it' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists todo_item_rules on public.todo_items;
create trigger todo_item_rules before insert or update on public.todo_items
  for each row execute function public.todo_item_rules();

-- Can the current user see this person's list? Private lists: only the person,
-- admins, and members given edit access to that list.
create or replace function public.todo_can_view(person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or (public.is_member() and exists (
            select 1 from public.todo_people tp
             where tp.id = person
               and (not tp.private
                    or tp.user_id = auth.uid()
                    or exists (select 1 from public.todo_editors e
                                where e.page_person = person and e.editor = auth.uid()))));
$$;

-- Server-side bookkeeping: creator, completion stamp, updated_at.
create or replace function public.todo_item_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.created_by := auth.uid(); end if;
    new.created_at := now();
    if new.done then new.done_at := now(); new.done_by := auth.uid();
    else new.done_at := null; new.done_by := null; end if;
    new.abandoned_at := null; new.abandoned_by := null;
  else
    new.created_by := old.created_by;          -- immutable
    new.created_at := old.created_at;
    if new.done and not old.done then new.done_at := now(); new.done_by := auth.uid();
    elsif not new.done then new.done_at := null; new.done_by := null;
    else new.done_at := old.done_at; new.done_by := old.done_by; end if;
    if new.abandoned and not old.abandoned then new.abandoned_at := now(); new.abandoned_by := auth.uid();
    elsif not new.abandoned then new.abandoned_at := null; new.abandoned_by := null;
    else new.abandoned_at := old.abandoned_at; new.abandoned_by := old.abandoned_by; end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists todo_items_stamp on public.todo_items;
create trigger todo_items_stamp before insert or update on public.todo_items
  for each row execute function public.todo_item_stamp();
drop function if exists public.todo_member_stamp();

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.todo_people  enable row level security;
alter table public.todo_editors enable row level security;
alter table public.todo_items   enable row level security;

-- roster
create policy todo_people_read on public.todo_people for select to authenticated
  using (public.todo_can_view(id));
create policy todo_people_admin_insert on public.todo_people for insert to authenticated
  with check (public.is_admin());
create policy todo_people_update on public.todo_people for update to authenticated
  using (public.is_admin() or (public.is_member() and user_id = auth.uid()))
  with check (public.is_admin() or (public.is_member() and user_id = auth.uid()));
create policy todo_people_admin_delete on public.todo_people for delete to authenticated
  using (public.is_admin());

-- delegated write access: everyone can see who may edit what; only admins change it
create policy todo_editors_read on public.todo_editors for select to authenticated
  using (public.todo_can_view(page_person));
create policy todo_editors_admin_insert on public.todo_editors for insert to authenticated
  with check (public.is_admin());
create policy todo_editors_admin_update on public.todo_editors for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy todo_editors_admin_delete on public.todo_editors for delete to authenticated
  using (public.is_admin());

-- items
create policy todo_items_read on public.todo_items for select to authenticated
  using (public.todo_can_view(person_id));
create policy todo_items_insert on public.todo_items for insert to authenticated
  with check (public.todo_can_edit(person_id));
create policy todo_items_update on public.todo_items for update to authenticated
  using (public.todo_can_edit(person_id)) with check (public.todo_can_edit(person_id));
create policy todo_items_delete on public.todo_items for delete to authenticated
  using (public.is_admin() or (public.todo_can_edit(person_id) and created_by = auth.uid()
                               and public.todo_list_kind(person_id) is distinct from 'pi'));

revoke all on public.todo_people, public.todo_editors, public.todo_items from anon;
grant select, insert, update, delete on public.todo_people, public.todo_editors, public.todo_items to authenticated;

-- Live updates: other people's check-offs appear without reloading (Supabase Realtime).
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['todo_items','todo_people'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                     and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

notify pgrst, 'reload schema';
