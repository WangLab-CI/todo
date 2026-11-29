-- Upgrade test: v1 schema with data → current todo_schema.sql. Run after
-- tests/mock_supabase_auth.sql + portal schema.sql + tests/fixtures/todo_schema_v1.sql, then this file.
\set ON_ERROR_STOP on
reset role;
insert into public.allowlist(email, role) values ('pi@lab.org','admin'), ('stu@lab.org','member'), ('pd@lab.org','member');
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','pi@lab.org','{"full_name":"The PI"}'),
 ('00000000-0000-0000-0000-00000000000b','stu@lab.org','{"name":"Student"}'),
 ('00000000-0000-0000-0000-00000000000d','pd@lab.org','{"name":"Postdoc"}');
insert into todo_members(user_id, color) values ('00000000-0000-0000-0000-00000000000a', '#3a86ff'), ('00000000-0000-0000-0000-00000000000b', '#d1495b');
insert into todo_editors(page_user, editor) values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000000d');
insert into todo_items(owner_id, title, meeting_date, done) values
  ('00000000-0000-0000-0000-00000000000b', 'Run qPCR', '2026-11-21', true),
  ('00000000-0000-0000-0000-00000000000b', 'Order antibodies', '2026-11-28', false),
  ('00000000-0000-0000-0000-00000000000a', 'Review report', '2026-11-28', false);
-- a member who has since left still owns an item
update public.allowlist set role = 'member' where email = 'pd@lab.org';
insert into todo_items(owner_id, title) values ('00000000-0000-0000-0000-00000000000d', 'Leftover task');
delete from public.allowlist where email = 'pd@lab.org';

\ir ../supabase/todo_schema.sql
\ir ../supabase/todo_schema.sql

do $$ begin
  assert to_regclass('public.todo_members') is null, 'old colour table removed';
  assert (select count(*) from todo_people where kind in ('pi','lab')) = 2, 'shared lists created';
  assert (select count(*) from todo_items) = 4, 'no items lost';
  assert (select count(*) from todo_items where person_id is null) = 0, 'every item has a person';
  assert (select tp.email from todo_items i join todo_people tp on tp.id = i.person_id where i.title = 'Run qPCR') = 'stu@lab.org', 'item mapped to its owner';
  assert (select done from todo_items where title = 'Run qPCR'), 'done kept';
  assert (select meeting_date from todo_items where title = 'Run qPCR') = '2026-11-21', 'meeting date kept';
  assert (select color from todo_people where email = 'stu@lab.org') = '#d1495b', 'colour carried over';
  assert (select count(*) from todo_editors e join todo_people tp on tp.id = e.page_person
          where tp.email = 'stu@lab.org' and e.editor = '00000000-0000-0000-0000-00000000000d') = 1, 'delegation carried over';
  assert not (select active from todo_people where email = 'pd@lab.org'), 'former member kept but hidden';
  assert (select tp.email from todo_items i join todo_people tp on tp.id = i.person_id where i.title = 'Leftover task') = 'pd@lab.org', 'former members item kept';
end $$;
\echo TO-DO MIGRATION TEST PASSED
