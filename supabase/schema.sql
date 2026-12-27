-- =============================================================================
-- TriLex Supabase 云同步建表 SQL
-- 直接整段粘贴到 Supabase Dashboard -> SQL Editor -> Run 执行即可
-- =============================================================================

create extension if not exists pgcrypto;

-- 1. 核心词库表：支持 TriLex 网页端、移动端及外部 AI 助手（如 Muse）共同读写
create table if not exists public.words (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  language text not null check (language in ('ja', 'en', 'ko')),
  word text not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint words_user_language_word_key unique (user_id, language, word)
);

-- 2. 常用查询索引（按用户 + 更新时间拉取增量/最新词库）
create index if not exists idx_words_user_updated
  on public.words (user_id, updated_at desc);

create index if not exists idx_words_user_language
  on public.words (user_id, language);

-- 3. 自动维护 updated_at（外部程序直接 UPDATE 时也能触发 last-write-wins 同步）
create or replace function public.trilex_set_words_updated_at()
returns trigger
language plpgsql
as $$
begin
  if new.updated_at is null or new.updated_at = old.updated_at then
    new.updated_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_words_set_updated_at on public.words;
create trigger trg_words_set_updated_at
  before update on public.words
  for each row
  execute function public.trilex_set_words_updated_at();

-- 4. 开启行级安全（RLS）：严格隔离，每个登录用户仅能读写自己 user_id 的行
alter table public.words enable row level security;

drop policy if exists "Users can read own words" on public.words;
create policy "Users can read own words"
  on public.words
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own words" on public.words;
create policy "Users can insert own words"
  on public.words
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own words" on public.words;
create policy "Users can update own words"
  on public.words
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own words" on public.words;
create policy "Users can delete own words"
  on public.words
  for delete
  to authenticated
  using (auth.uid() = user_id);
