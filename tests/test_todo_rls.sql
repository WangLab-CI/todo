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

do $$ begin
  assert (select count(*) from todo_people where kind = 'person') = 3, 'members who signed in are on the roster (stranger is not)';
  assert (select user_id from todo_people where email = 'stu@lab.org') = '00000000-0000-0000-0000-00000000000b', 'linked to account';
  assert (select name from todo_people where email = 'pi@lab.org') = 'The PI', 'name from profile';
end $$;

set role authenticated;

-- ---- PI (admin): adds a person who has not joined yet, and records items for them
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
insert into todo_people(email, name, color) values (' New.Student@Lab.org ', 'New Student', '#3A86FF');
insert into todo_items(person_id, title, meeting_date)
  select id, 'Read the lab handbook', '2026-11-28' from todo_people where email = 'new.student@lab.org';
insert into todo_items(person_id, title)
  select id, 'Run qPCR on batch 3' from todo_people where email = 'stu@lab.org';
insert into todo_items(person_id, title)
  select id, 'Draft figure 2' from todo_people where email = 'pd@lab.org';
update todo_people set color = '#d1495b' where email = 'stu@lab.org';       -- admin sets someone's colour
do $$ begin
  assert (select email from todo_people where name = 'New Student') = 'new.student@lab.org', 'email normalised';
  assert (select color from todo_people where name = 'New Student') = '#3a86ff', 'colour lowercased';
  assert (select user_id from todo_people where name = 'New Student') is null, 'not joined yet';
  assert (select count(*) from todo_items) = 3, 'admin added items, including for someone not yet joined';
  begin insert into todo_people(email) values ('not-an-email'); assert false, 'invalid email rejected';
  exception when check_violation then null; end;
  begin insert into todo_people(email) values ('stu@lab.org'); assert false, 'duplicate email rejected';
  exception when unique_violation then null; end;
end $$;

-- ---- student (member)
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',false);
insert into todo_items(person_id, title, created_by)
  select id, 'Order antibodies', '00000000-0000-0000-0000-00000000000a' from todo_people where email = 'stu@lab.org';
update todo_items set done = true where title = 'Run qPCR on batch 3';
update todo_items set done = true where title in ('Draft figure 2', 'Read the lab handbook');   -- not theirs: 0 rows
delete from todo_items where title = 'Run qPCR on batch 3';                                     -- added by PI: 0 rows
update todo_people set color = '#6a994e', name = 'Stu' where email = 'stu@lab.org';
update todo_people set color = '#000000' where email = 'pi@lab.org';                            -- not theirs: 0 rows
do $$ begin
  assert (select count(*) from todo_people) = 6, 'member reads the roster (4 people + 2 shared lists)';
  assert (select count(*) from todo_items) = 4, 'member reads all lists';
  assert (select created_by from todo_items where title = 'Order antibodies') = '00000000-0000-0000-0000-00000000000b', 'creator cannot be spoofed';
  assert (select done from todo_items where title = 'Run qPCR on batch 3'), 'member ticks own item';
  assert (select done_by from todo_items where title = 'Run qPCR on batch 3') = '00000000-0000-0000-0000-00000000000b', 'done_by stamped';
  assert not (select done from todo_items where title = 'Draft figure 2'), 'cannot tick others items';
  assert not (select done from todo_items where title = 'Read the lab handbook'), 'cannot tick a not-yet-joined persons items';
  assert exists (select 1 from todo_items where title = 'Run qPCR on batch 3'), 'cannot delete item added by PI';
  assert (select color from todo_people where email = 'stu@lab.org') = '#6a994e', 'member changes own colour';
  assert (select name from todo_people where email = 'stu@lab.org') = 'Stu', 'member changes own display name';
  assert (select color from todo_people where email = 'pi@lab.org') is null, 'cannot change others colour';
  begin update todo_people set active = false where email = 'stu@lab.org'; assert false, 'member cannot hide self';
  exception when insufficient_privilege then null; end;
  begin update todo_people set email = 'x@y.org' where email = 'stu@lab.org'; assert false, 'member cannot change email';
  exception when insufficient_privilege then null; end;
  begin update todo_people set description = 'mine' where email = 'stu@lab.org'; assert false, 'member cannot set a list message';
  exception when insufficient_privilege then null; end;
  begin insert into todo_people(email) values ('friend@lab.org'); assert false, 'member cannot add people';
  exception when insufficient_privilege then null; end;
  begin insert into todo_items(person_id, title) select id, 'x' from todo_people where email = 'new.student@lab.org';
    assert false, 'member cannot add to someone elses list';
  exception when insufficient_privilege then null; end;
  begin update todo_items set person_id = (select id from todo_people where email = 'pd@lab.org') where title = 'Order antibodies';
    assert false, 'member cannot move item to another list';
  exception when insufficient_privilege then null; end;
  begin insert into todo_editors(page_person, editor) select id, '00000000-0000-0000-0000-00000000000b' from todo_people where email = 'pd@lab.org';
    assert false, 'member cannot grant access';
  exception when insufficient_privilege then null; end;
end $$;
delete from todo_items where title = 'Order antibodies';
do $$ begin assert not exists (select 1 from todo_items where title = 'Order antibodies'), 'member deletes own item'; end $$;

-- ---- the new student signs in BEFORE being allowlisted: not linked; approved later: linked
reset role;
insert into auth.users(id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-00000000000e', 'new.student@lab.org', '{"name":"Newbie"}');
do $$ begin
  assert (select user_id from todo_people where email = 'new.student@lab.org') is null, 'pending account not linked';
end $$;
set role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
insert into allowlist(email, role) values ('new.student@lab.org', 'member');
do $$ begin
  assert (select user_id from todo_people where email = 'new.student@lab.org') = '00000000-0000-0000-0000-00000000000e', 'linked once approved';
  assert (select name from todo_people where email = 'new.student@lab.org') = 'New Student', 'admin-given name kept';
  assert (select count(*) from todo_people where email = 'new.student@lab.org') = 1, 'no duplicate row';
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000e","role":"authenticated"}',false);
update todo_items set done = true where title = 'Read the lab handbook';
insert into todo_items(person_id, title) select id, 'Book induction' from todo_people where email = 'new.student@lab.org';
do $$ begin
  assert (select done from todo_items where title = 'Read the lab handbook'), 'new member ticks item recorded before they joined';
  assert exists (select 1 from todo_items where title = 'Book induction'), 'new member adds to own list';
end $$;

-- ---- someone already allowlisted who signs in for the first time claims the admin-made row
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
insert into allowlist(email, role) values ('visitor@lab.org', 'member');
insert into todo_people(email, name) values ('visitor@lab.org', 'Visiting Student');
reset role;
insert into auth.users(id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-00000000000f', 'visitor@lab.org', '{}');
do $$ begin
  assert (select user_id from todo_people where email = 'visitor@lab.org') = '00000000-0000-0000-0000-00000000000f', 'claimed on first sign-in';
end $$;
set role authenticated;

-- ---- delegation: PI lets the postdoc edit the student's list, then revokes it
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
insert into todo_editors(page_person, editor) select id, '00000000-0000-0000-0000-00000000000d' from todo_people where email = 'stu@lab.org';
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000d","role":"authenticated"}',false);
insert into todo_items(person_id, title) select id, 'Show the FACS gating' from todo_people where email = 'stu@lab.org';
do $$ begin
  assert exists (select 1 from todo_items where title = 'Show the FACS gating'), 'delegate adds on granted list';
  begin insert into todo_items(person_id, title) select id, 'x' from todo_people where email = 'pi@lab.org';
    assert false, 'delegate still cannot write PI list';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
delete from todo_editors;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000d","role":"authenticated"}',false);
do $$ begin
  begin insert into todo_items(person_id, title) select id, 'x' from todo_people where email = 'stu@lab.org';
    assert false, 'revoked delegate insert should fail';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- private lists: only the person, admins and their editors can see them
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',false);
do $$ begin
  begin update todo_people set private = true where email = 'stu@lab.org'; assert false, 'member cannot make own list private';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
update todo_people set private = true where email = 'pd@lab.org';
insert into todo_editors(page_person, editor) select id, '00000000-0000-0000-0000-00000000000e' from todo_people where email = 'pd@lab.org';
do $$ begin
  assert (select private from todo_people where email = 'pd@lab.org'), 'admin makes a list private';
  assert exists (select 1 from todo_items where title = 'Draft figure 2'), 'admin still sees private items';
end $$;
-- another member: cannot see the person, their items, or who may edit the list
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',false);
do $$ begin
  assert not exists (select 1 from todo_people where email = 'pd@lab.org'), 'private person hidden from other members';
  assert not exists (select 1 from todo_items where title = 'Draft figure 2'), 'private items hidden from other members';
  assert (select count(*) from todo_editors) = 0, 'editors of a private list hidden';
  assert exists (select 1 from todo_items where title = 'Run qPCR on batch 3'), 'own items still visible';
  assert (select count(*) from todo_people) = 6, 'other lists still visible';
end $$;
update todo_items set done = true where title = 'Draft figure 2';   -- cannot touch what it cannot see
-- the person themselves still sees and edits their own list
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000d","role":"authenticated"}',false);
update todo_items set done = true where title = 'Draft figure 2';
do $$ begin
  assert exists (select 1 from todo_people where email = 'pd@lab.org' and private), 'person sees own private list';
  assert (select done from todo_items where title = 'Draft figure 2'), 'person edits own private list';
  assert (select done_by from todo_items where title = 'Draft figure 2') = '00000000-0000-0000-0000-00000000000d', 'ticked by the owner, not the other member';
end $$;
-- a member given edit access sees it
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000e","role":"authenticated"}',false);
do $$ begin
  assert exists (select 1 from todo_items where title = 'Draft figure 2'), 'editor sees the private list';
end $$;
-- making it public again restores visibility
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
update todo_people set private = false where email = 'pd@lab.org';
delete from todo_editors;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',false);
do $$ begin
  assert exists (select 1 from todo_items where title = 'Draft figure 2'), 'visible again once not private';
end $$;

-- ---- shared lists: PI list (designated people complete; creators abandon) and Lab list
do $$ begin
  assert (select count(*) from todo_people where kind = 'pi') = 1, 'one PI list';
  assert (select count(*) from todo_people where kind = 'lab') = 1, 'one Lab list';
  assert (select email from todo_people where kind = 'pi') is null, 'shared list has no email';
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
-- admin designates the postdoc to complete PI-list items
insert into todo_editors(page_person, editor) select id, '00000000-0000-0000-0000-00000000000d' from todo_people where kind = 'pi';
do $$ begin
  begin insert into todo_people(kind, name) values ('pi', 'Second PI list'); assert false, 'only one PI list';
  exception when unique_violation then null; end;
  update todo_people set description = 'Let me know what you need' where kind = 'pi';
  assert (select description from todo_people where kind = 'pi') = 'Let me know what you need', 'admin sets the PI list message';
  begin update todo_people set description = repeat('x', 501) where kind = 'pi'; assert false, 'message length limited';
  exception when check_violation then null; end;
end $$;
-- student adds to both shared lists
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',false);
insert into todo_items(person_id, title) select id, 'Sign my fellowship form' from todo_people where kind = 'pi';
insert into todo_items(person_id, title) select id, 'Order more pipette tips' from todo_people where kind = 'lab';
do $$ begin
  assert (select created_by from todo_items where title = 'Sign my fellowship form') = '00000000-0000-0000-0000-00000000000b', 'adder recorded';
  begin update todo_items set done = true where title = 'Sign my fellowship form'; assert false, 'undesignated member cannot complete PI item';
  exception when insufficient_privilege then null; end;
  begin insert into todo_items(person_id, title, done) select id, 'x', true from todo_people where kind = 'pi';
    assert false, 'cannot add an already-completed PI item';
  exception when insufficient_privilege then null; end;
  begin insert into todo_items(person_id, title, abandoned) select id, 'x', true from todo_people where kind = 'lab';
    assert false, 'abandon only on PI list';
  exception when check_violation then null; end;
end $$;
-- the postdoc: can complete PI items, cannot edit or abandon someone else's item; completes on the Lab list
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000d","role":"authenticated"}',false);
insert into todo_items(person_id, title) select id, 'Approve the reagent order' from todo_people where kind = 'pi';
update todo_items set done = true where title = 'Order more pipette tips';
do $$ begin
  assert (select done_by from todo_items where title = 'Order more pipette tips') = '00000000-0000-0000-0000-00000000000d', 'Lab list: anyone completes, name recorded';
  begin update todo_items set title = 'changed' where title = 'Sign my fellowship form'; assert false, 'cannot edit someone elses shared item';
  exception when insufficient_privilege then null; end;
  begin update todo_items set abandoned = true where title = 'Sign my fellowship form'; assert false, 'cannot abandon someone elses item';
  exception when insufficient_privilege then null; end;
end $$;
update todo_items set done = true where title = 'Approve the reagent order';
do $$ begin
  assert (select done_by from todo_items where title = 'Approve the reagent order') = '00000000-0000-0000-0000-00000000000d', 'designated person completes PI item';
end $$;
-- the student abandons their own PI item; cannot delete it (PI list keeps a record); can delete own Lab item
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',false);
update todo_items set abandoned = true where title = 'Sign my fellowship form';
delete from todo_items where title = 'Sign my fellowship form';
do $$ begin
  assert (select abandoned from todo_items where title = 'Sign my fellowship form'), 'creator abandons';
  assert (select abandoned_by from todo_items where title = 'Sign my fellowship form') = '00000000-0000-0000-0000-00000000000b', 'abandoned_by stamped';
  assert (select abandoned_at from todo_items where title = 'Sign my fellowship form') is not null, 'abandoned_at stamped';
  assert exists (select 1 from todo_items where title = 'Sign my fellowship form'), 'creator cannot delete a PI-list item';
  begin update todo_items set done = false where title = 'Approve the reagent order'; assert false, 'undesignated member cannot un-complete a PI item';
  exception when insufficient_privilege then null; end;
end $$;
update todo_items set abandoned = false where title = 'Sign my fellowship form';
do $$ begin
  assert (select abandoned_at from todo_items where title = 'Sign my fellowship form') is null, 'un-abandon clears stamp';
end $$;
-- an abandoned item cannot be completed, even by the designated person
update todo_items set abandoned = true where title = 'Sign my fellowship form';
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000d","role":"authenticated"}',false);
do $$ begin
  begin update todo_items set done = true where title = 'Sign my fellowship form'; assert false, 'abandoned cannot be completed';
  exception when check_violation then null; end;
end $$;
-- admin can do everything, including deleting PI items
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
delete from todo_items where title = 'Sign my fellowship form';
do $$ begin
  assert not exists (select 1 from todo_items where title = 'Sign my fellowship form'), 'admin deletes PI item';
  begin update todo_people set kind = 'person' where kind = 'lab'; assert false, 'a person list needs an email';
  exception when check_violation then null; end;
  begin insert into todo_people(name) values ('No email'); assert false, 'person without email rejected';
  exception when check_violation then null; end;
end $$;
delete from todo_editors;

-- ---- admin archives and removes people
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',false);
update todo_people set active = false where email = 'visitor@lab.org';
insert into todo_items(person_id, title) select id, 'temp' from todo_people where email = 'visitor@lab.org';
delete from todo_people where email = 'visitor@lab.org';
do $$ begin
  assert not exists (select 1 from todo_items where title = 'temp'), 'removing a person removes their items';
end $$;

-- ---- pending outsider sees nothing
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000c","role":"authenticated"}',false);
do $$ begin
  assert (select count(*) from todo_items) = 0, 'pending sees no items';
  assert (select count(*) from todo_people) = 0, 'pending sees no roster';
end $$;

-- ---- anon sees nothing
reset role; set role anon;
do $$ begin
  begin perform 1 from todo_items; assert false, 'anon read should fail';
  exception when insufficient_privilege then null; end;
  begin perform 1 from todo_people; assert false, 'anon roster read should fail';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
\echo ALL TO-DO RLS TESTS PASSED
