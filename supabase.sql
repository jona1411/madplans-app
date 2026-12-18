-- Madlog: kør hele denne fil én gang i Supabase → SQL Editor → Run

create table if not exists public.madlog (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  key        text        not null,
  data       jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create index if not exists madlog_user_updated on public.madlog (user_id, updated_at);

-- Tidsstempel sættes altid af serveren
create or replace function public.madlog_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists madlog_touch on public.madlog;
create trigger madlog_touch before insert or update on public.madlog
for each row execute function public.madlog_touch();

-- Kun du kan se og ændre dine egne data
alter table public.madlog enable row level security;

drop policy if exists "Egne data" on public.madlog;
create policy "Egne data" on public.madlog
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.madlog to authenticated;
revoke all on public.madlog from anon;
