-- Run after tests/mock_supabase_auth.sql + the portal's schema.sql + supabase/todo_schema.sql.
-- Any failed assertion raises.
\set ON_ERROR_STOP on
reset role;
insert into public.allowlist(email, role) values ('pi@lab.org','admin'), ('stu@lab.org','member'), ('pd@lab.org','member')
  on conflict (email) do update set role = excluded.role;
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','PI@lab.org','{"full_name":"The PI"}'),
 ('00000000-0000-0000-0000-00000000000b','stu@lab.org','{"name":"Student"}'),
 ('00000000-0000-0000-0000-00000000000c','random@gmail.com','{}'),
 ('00000000-0000-0000-0000-00000000000d','pd@lab.org','{"name":"Postdoc"}')
  on conflict (id) do nothing;
-- (test_rls.sql may have toggled random@gmail.com; make sure it is pending)
update public.profiles set role = 'pending' where email = 'random@gmail.com';

set role authenticated;

-- ---- PI (admin): writes on any page, grants access
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
insert into todo_members(user_id, color) values ('00000000-0000-0000-0000-00000000000a', '#3A86FF');
insert into todo_members(user_id, color) values ('00000000-0000-0000-0000-00000000000b', '#d1495b');  -- admin sets someone else's colour
insert into todo_items(owner_id, title, meeting_date) values
  ('00000000-0000-0000-0000-00000000000b', 'Run qPCR on batch 3', '2026-11-28'),
  ('00000000-0000-0000-0000-00000000000d', 'Draft figure 2', '2026-11-28'),
  ('00000000-0000-0000-0000-00000000000a', 'Review student report', '2026-11-28');
do $$ begin
  assert (select color from todo_members where user_id='00000000-0000-0000-0000-00000000000a')='#3a86ff', 'colour lowercased';
  assert (select count(*) from todo_items)=3, 'admin added items on three pages';
  assert (select created_by from todo_items where title='Draft figure 2')='00000000-0000-0000-0000-00000000000a', 'creator stamped';
end $$;

-- ---- student (member): own page writable, others read-only
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',false);
insert into todo_items(owner_id, title, created_by) values
  ('00000000-0000-0000-0000-00000000000b', 'Order antibodies', '00000000-0000-0000-0000-00000000000a');  -- spoofed creator
update todo_items set done = true where title = 'Run qPCR on batch 3';
update todo_items set done = true where title = 'Draft figure 2';        -- not theirs: silently 0 rows
delete from todo_items where title = 'Run qPCR on batch 3';              -- created by PI: 0 rows
do $$ begin
  assert (select count(*) from todo_items)=4, 'member reads all pages';
  assert (select created_by from todo_items where title='Order antibodies')='00000000-0000-0000-0000-00000000000b', 'creator cannot be spoofed';
  assert (select done from todo_items where title='Run qPCR on batch 3'), 'member checks own item';
  assert (select done_by from todo_items where title='Run qPCR on batch 3')='00000000-0000-0000-0000-00000000000b', 'done_by stamped';
  assert (select done_at from todo_items where title='Run qPCR on batch 3') is not null, 'done_at stamped';
  assert not (select done from todo_items where title='Draft figure 2'), 'member cannot check others items';
  assert exists (select 1 from todo_items where title='Run qPCR on batch 3'), 'member cannot delete item created by PI';
  begin insert into todo_items(owner_id, title) values ('00000000-0000-0000-0000-00000000000d', 'x');
    assert false, 'member insert on other page should fail';
  exception when insufficient_privilege then null; end;
  begin update todo_items set owner_id='00000000-0000-0000-0000-00000000000d' where title='Order antibodies';
    assert false, 'member cannot move item to another page';
  exception when insufficient_privilege then null; end;
  begin insert into todo_editors(page_user, editor) values ('00000000-0000-0000-0000-00000000000d','00000000-0000-0000-0000-00000000000b');
    assert false, 'member cannot grant access';
  exception when insufficient_privilege then null; end;
  update todo_members set color = '#000000' where user_id = '00000000-0000-0000-0000-00000000000a';
  assert (select color from todo_members where user_id='00000000-0000-0000-0000-00000000000a')='#3a86ff', 'member cannot change others colour';
  update todo_members set color = '#6a994e' where user_id = '00000000-0000-0000-0000-00000000000b';
  assert (select color from todo_members where user_id='00000000-0000-0000-0000-00000000000b')='#6a994e', 'member changes own colour';
  begin insert into todo_members(user_id, color) values ('00000000-0000-0000-0000-00000000000d', '#111111');
    assert false, 'member cannot set colour for someone else';
  exception when insufficient_privilege then null; end;
  begin update todo_members set color = 'red' where user_id = '00000000-0000-0000-0000-00000000000b';
    assert false, 'invalid colour rejected';
  exception when check_violation then null; end;
end $$;
update todo_items set done = false where title = 'Run qPCR on batch 3';
delete from todo_items where title = 'Order antibodies';                  -- own item: allowed
do $$ begin
  assert (select done_at from todo_items where title='Run qPCR on batch 3') is null, 'unchecking clears done_at';
  assert not exists (select 1 from todo_items where title='Order antibodies'), 'member deletes own item';
end $$;

-- ---- PI grants the postdoc write access to the student's page
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
insert into todo_editors(page_user, editor) values ('00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000d');

select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000d","role":"authenticated"}',false);
insert into todo_items(owner_id, title) values ('00000000-0000-0000-0000-00000000000b', 'Show postdoc the FACS gating');
update todo_items set done = true where title = 'Run qPCR on batch 3';
do $$ begin
  assert exists (select 1 from todo_items where title='Show postdoc the FACS gating'), 'delegate adds on granted page';
  assert (select done_by from todo_items where title='Run qPCR on batch 3')='00000000-0000-0000-0000-00000000000d', 'delegate checks item';
  begin insert into todo_items(owner_id, title) values ('00000000-0000-0000-0000-00000000000a', 'x');
    assert false, 'delegate still cannot write PI page';
  exception when insufficient_privilege then null; end;
end $$;

-- PI revokes; postdoc loses write access
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
delete from todo_editors;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000d","role":"authenticated"}',false);
do $$ begin
  begin insert into todo_items(owner_id, title) values ('00000000-0000-0000-0000-00000000000b', 'x');
    assert false, 'revoked delegate insert should fail';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- pending outsider sees nothing
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000c","role":"authenticated"}',false);
do $$ begin
  assert (select count(*) from todo_items)=0, 'pending sees no items';
  assert (select count(*) from todo_members)=0, 'pending sees no colours';
  begin insert into todo_items(owner_id, title) values ('00000000-0000-0000-0000-00000000000c', 'x');
    assert false, 'pending cannot add to own page';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- anon sees nothing
reset role; set role anon;
do $$ begin
  begin perform 1 from todo_items; assert false, 'anon read should fail';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
\echo ALL TO-DO RLS TESTS PASSED
