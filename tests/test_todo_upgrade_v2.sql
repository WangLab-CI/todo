-- Upgrade test: roster version (v2, before private and shared lists) with data → current.
-- Run after tests/mock_supabase_auth.sql + portal schema.sql + tests/fixtures/todo_schema_v2.sql.
\set ON_ERROR_STOP on
reset role;
insert into public.allowlist(email, role) values ('pi@lab.org','admin'), ('stu@lab.org','member');
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','pi@lab.org','{"full_name":"The PI"}'),
 ('00000000-0000-0000-0000-00000000000b','stu@lab.org','{"name":"Student"}');
insert into todo_people(email, name, color) values ('new@lab.org', 'Not Yet Joined', '#3a86ff');
insert into todo_items(person_id, title, done) select id, 'Run qPCR', true from todo_people where email = 'stu@lab.org';
insert into todo_items(person_id, title) select id, 'Read handbook' from todo_people where email = 'new@lab.org';

\ir ../supabase/todo_schema.sql
\ir ../supabase/todo_schema.sql

do $$ begin
  assert (select count(*) from todo_items) = 2, 'no items lost';
  assert (select done from todo_items where title = 'Run qPCR'), 'done kept';
  assert (select count(*) from todo_people where kind = 'person') = 3, 'people kept';
  assert (select color from todo_people where email = 'new@lab.org') = '#3a86ff', 'colour kept';
  assert (select count(*) from todo_people where kind in ('pi','lab')) = 2, 'shared lists created once';
  assert not (select bool_or(private) from todo_people), 'nothing private by default';
  assert not (select bool_or(abandoned) from todo_items), 'nothing abandoned by default';
end $$;
\echo TO-DO V2 UPGRADE TEST PASSED
