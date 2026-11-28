-- =====================================================================
-- Lab To-do — Supabase schema (https://wanglab-ci.github.io/todo/)
-- Same Supabase project as the paper portal. Run AFTER the portal's
-- supabase/schema.sql (WangLab-CI/paper_database), in Supabase → SQL Editor.
-- Safe to re-run.
--
-- Uses the portal's allowlist, profiles, is_member() and is_admin().
-- Access rules, enforced by Row Level Security:
--   * every lab member can READ every member's to-do page;
--   * a member can WRITE (add, edit, check off) items on their OWN page;
--   * an admin can write on EVERY page and can grant a member write access
--     to another member's page (todo_editors);
--   * an item can be deleted by an admin or by the person who created it;
--   * a member can change their own colour; an admin can change anyone's.
-- =====================================================================

-- Per-member display settings (colour). One row per member.
create table if not exists public.todo_members (
  user_id     uuid primary key references public.profiles(id) on delete cascade,
  color       text not null check (color ~ '^#[0-9a-f]{6}$'),
  updated_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at  timestamptz not null default now()
);

-- Extra write access granted by an admin: `editor` may write on `page_user`'s page.
create table if not exists public.todo_editors (
  page_user   uuid not null references public.profiles(id) on delete cascade,
  editor      uuid not null references public.profiles(id) on delete cascade,
  granted_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  primary key (page_user, editor),
  check (page_user <> editor)
);

create table if not exists public.todo_items (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references public.profiles(id) on delete cascade,  -- whose page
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
create index if not exists todo_items_owner_idx   on public.todo_items (owner_id, done);
create index if not exists todo_items_meeting_idx on public.todo_items (meeting_date desc);

-- Can the current user write on this member's page?
create or replace function public.todo_can_edit(page uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or (public.is_member() and (
            page = auth.uid()
         or exists (select 1 from public.todo_editors e
                    where e.page_user = page and e.editor = auth.uid())));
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
  else
    new.created_by := old.created_by;          -- immutable
    new.created_at := old.created_at;
    if new.done and not old.done then new.done_at := now(); new.done_by := auth.uid();
    elsif not new.done then new.done_at := null; new.done_by := null;
    else new.done_at := old.done_at; new.done_by := old.done_by; end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists todo_items_stamp on public.todo_items;
create trigger todo_items_stamp before insert or update on public.todo_items
  for each row execute function public.todo_item_stamp();

create or replace function public.todo_member_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.color := lower(new.color);
  new.updated_at := now();
  if auth.uid() is not null then new.updated_by := auth.uid(); end if;
  return new;
end $$;

drop trigger if exists todo_members_stamp on public.todo_members;
create trigger todo_members_stamp before insert or update on public.todo_members
  for each row execute function public.todo_member_stamp();

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.todo_members enable row level security;
alter table public.todo_editors enable row level security;
alter table public.todo_items   enable row level security;

do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
           where schemaname = 'public' and tablename in ('todo_members','todo_editors','todo_items') loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- colours
create policy todo_members_read on public.todo_members for select to authenticated
  using (public.is_member());
create policy todo_members_insert on public.todo_members for insert to authenticated
  with check (public.is_admin() or (public.is_member() and user_id = auth.uid()));
create policy todo_members_update on public.todo_members for update to authenticated
  using (public.is_admin() or (public.is_member() and user_id = auth.uid()))
  with check (public.is_admin() or (public.is_member() and user_id = auth.uid()));
create policy todo_members_delete on public.todo_members for delete to authenticated
  using (public.is_admin());

-- delegated write access: everyone can see who may edit what; only admins change it
create policy todo_editors_read on public.todo_editors for select to authenticated
  using (public.is_member());
create policy todo_editors_admin_insert on public.todo_editors for insert to authenticated
  with check (public.is_admin());
create policy todo_editors_admin_update on public.todo_editors for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy todo_editors_admin_delete on public.todo_editors for delete to authenticated
  using (public.is_admin());

-- items
create policy todo_items_read on public.todo_items for select to authenticated
  using (public.is_member());
create policy todo_items_insert on public.todo_items for insert to authenticated
  with check (public.todo_can_edit(owner_id));
create policy todo_items_update on public.todo_items for update to authenticated
  using (public.todo_can_edit(owner_id)) with check (public.todo_can_edit(owner_id));
create policy todo_items_delete on public.todo_items for delete to authenticated
  using (public.is_admin() or (public.todo_can_edit(owner_id) and created_by = auth.uid()));

revoke all on public.todo_members, public.todo_editors, public.todo_items from anon;
grant select, insert, update, delete on public.todo_members, public.todo_editors, public.todo_items to authenticated;

-- Live updates: other people's check-offs appear without reloading (Supabase Realtime).
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                   and schemaname = 'public' and tablename = 'todo_items') then
      alter publication supabase_realtime add table public.todo_items;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                   and schemaname = 'public' and tablename = 'todo_members') then
      alter publication supabase_realtime add table public.todo_members;
    end if;
  end if;
end $$;

notify pgrst, 'reload schema';
