-- ============================================================
-- Refine OS — Store products (editable packages / sessions / memberships)
-- Run once in Supabase → SQL Editor. Seeds your current catalog.
-- ============================================================

create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  name        text,
  category    text,          -- Drop-in | Class Pack | Private Pack | Membership | Intro
  price       numeric default 0,
  sessions    int default 0, -- 0 = membership / unlimited
  applies_to  text,          -- class | appointment
  location    text,          -- KC | SD
  exp_days    int default 0, -- 0 = never expires
  recurring   boolean default false,
  active      boolean default true,
  sort_order  int default 0,
  created_at  timestamptz default now()
);
alter table public.products enable row level security;
drop policy if exists "staff all products" on public.products;
create policy "staff all products" on public.products
  for all to authenticated using (true) with check (true);
-- anonymous (not-signed-in) clients can READ the store
drop policy if exists "anon read products" on public.products;
create policy "anon read products" on public.products
  for select to anon using (active = true);

do $$ begin alter publication supabase_realtime add table public.products; exception when duplicate_object then null; end $$;

-- Seed current catalog (only if table is empty)
insert into public.products (name,category,price,sessions,applies_to,location,exp_days,recurring,sort_order)
select * from (values
  ('Technical Class Drop-in','Drop-in',40,1,'class','KC',0,false,1),
  ('5 Technical Class Pack','Class Pack',175,5,'class','KC',180,false,2),
  ('10 Technical Class Pack','Class Pack',345,10,'class','KC',365,false,3),
  ('20 Technical Class Pack','Class Pack',620,20,'class','KC',365,false,4),
  ('Private Lesson (single)','Private Pack',90,1,'appointment','KC',0,false,5),
  ('5 Private Lessons','Private Pack',420,5,'appointment','KC',180,false,6),
  ('10 Private Lessons','Private Pack',825,10,'appointment','KC',365,false,7),
  ('Unlimited Monthly','Membership',199,0,'class','KC',0,true,8),
  ('8x / Month Membership','Membership',140,0,'class','KC',0,true,9),
  ('Free Intro Session','Intro',0,1,'class','SD',30,false,10),
  ('Technical Class Drop-in','Drop-in',40,1,'class','SD',0,false,11),
  ('5 Technical Class Pack','Class Pack',180,5,'class','SD',180,false,12),
  ('10 Technical Class Pack','Class Pack',340,10,'class','SD',365,false,13),
  ('20 Technical Class Pack','Class Pack',750,20,'class','SD',365,false,14),
  ('Private Lesson (single)','Private Pack',99,1,'appointment','SD',0,false,15),
  ('5 Private Lessons','Private Pack',445,5,'appointment','SD',180,false,16),
  ('10 Private Lessons','Private Pack',850,10,'appointment','SD',365,false,17),
  ('20 Private Lessons','Private Pack',1500,20,'appointment','SD',365,false,18),
  ('Unlimited Monthly','Membership',219,0,'class','SD',0,true,19)
) as v
where not exists (select 1 from public.products);
