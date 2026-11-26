-- ============================================================
-- Refine OS — Editable custom forms + responses
-- Coaches/staff build forms to request info; clients submit focus/goals
-- for private & small-group sessions. Run once in Supabase → SQL Editor.
-- ============================================================
create table if not exists public.custom_forms (
  id          uuid primary key default gen_random_uuid(),
  title       text,
  description text,
  fields      jsonb default '[]'::jsonb,  -- [{"label":"...","type":"text|textarea|select","options":["a","b"]}]
  audience    text default 'client',       -- client | coach
  active      boolean default true,
  created_at  timestamptz default now()
);
alter table public.custom_forms enable row level security;
drop policy if exists "staff manage forms" on public.custom_forms;
create policy "staff manage forms" on public.custom_forms for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "read active forms" on public.custom_forms;
create policy "read active forms" on public.custom_forms for select to authenticated using (active = true);

create table if not exists public.form_responses (
  id          uuid primary key default gen_random_uuid(),
  form_id     uuid,
  form_title  text,
  client_id   uuid,
  client_name text,
  answers     jsonb default '{}'::jsonb,
  created_at  timestamptz default now()
);
create index if not exists fr_form_idx on public.form_responses (form_id);
create index if not exists fr_client_idx on public.form_responses (client_id);
alter table public.form_responses enable row level security;
drop policy if exists "staff all responses" on public.form_responses;
create policy "staff all responses" on public.form_responses for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "client own responses" on public.form_responses;
create policy "client own responses" on public.form_responses for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

do $$ begin alter publication supabase_realtime add table public.form_responses; exception when duplicate_object then null; end $$;

-- Seed a default private-session focus form
insert into public.custom_forms (title, description, audience, fields)
select 'Private Session Focus Request',
  'Tell your coach what you want to work on so we can tailor your 1-on-1 or small-group sessions.',
  'client',
  '[{"label":"What do you most want to improve?","type":"textarea"},
    {"label":"Primary position","type":"select","options":["Goalkeeper","Defender","Midfielder","Forward","Winger","Any"]},
    {"label":"Specific skills to focus on","type":"textarea"},
    {"label":"Short-term goal (next 4-6 weeks)","type":"text"},
    {"label":"Preferred coach (optional)","type":"text"},
    {"label":"Anything else we should know?","type":"textarea"}]'::jsonb
where not exists (select 1 from public.custom_forms where title='Private Session Focus Request');
