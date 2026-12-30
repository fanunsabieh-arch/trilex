-- =============================================================================
-- TriLex「摘录」功能建表、RLS 与 Muse API 扩展 SQL（幂等脚本，可重复执行）
--
-- 执行顺序（Supabase Dashboard -> SQL Editor -> Run）：
--   1. supabase/schema.sql             （若尚未执行：建 public.words 与 RLS）
--   2. supabase/supabase_muse_api.sql  （若尚未执行：建 public.api_tokens 与令牌 RPC）
--   3. supabase/supabase_excerpts.sql  （本文件：建 public.excerpts、public.excerpt_words、
--                                        RLS 及 insert_excerpts_with_token_header RPC）
--
-- 安全保证：
--   - 不会删除或修改现有 public.words、public.api_tokens 数据
--   - 所有建表/索引/触发器/策略/函数均为幂等，可重复执行不报错
--   - anon 角色禁止直写/直读 excerpts 与 excerpt_words，仅允许通过令牌校验 RPC 写入
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. 摘录主表 public.excerpts
-- -----------------------------------------------------------------------------
create table if not exists public.excerpts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  language text not null check (language in ('ja', 'en', 'ko')),
  title text,
  original_text text not null,
  translation text,
  source text,
  note text,
  tags text[] not null default '{}'::text[],
  grammar_notes jsonb not null default '[]'::jsonb
    check (jsonb_typeof(grammar_notes) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_excerpts_user_updated
  on public.excerpts (user_id, updated_at desc);

create index if not exists idx_excerpts_user_language
  on public.excerpts (user_id, language);

-- 用于 Muse API 幂等去重加速（按 user_id + language + 归一化原文哈希）
create index if not exists idx_excerpts_user_lang_orig_md5
  on public.excerpts (user_id, language, md5(btrim(replace(original_text, E'\r\n', E'\n'))));

-- 自动维护 updated_at（与 public.words 一致）
create or replace function public.trilex_set_excerpts_updated_at()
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

drop trigger if exists trg_excerpts_set_updated_at on public.excerpts;
create trigger trg_excerpts_set_updated_at
  before update on public.excerpts
  for each row
  execute function public.trilex_set_excerpts_updated_at();

-- 行级安全（RLS）与权限隔离：仅登录用户可读写本人摘录，严格禁止 anon 直读写
alter table public.excerpts enable row level security;

revoke all on table public.excerpts from public, anon;
grant select, insert, update, delete on table public.excerpts to authenticated;

drop policy if exists "Users can read own excerpts" on public.excerpts;
create policy "Users can read own excerpts"
  on public.excerpts
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own excerpts" on public.excerpts;
create policy "Users can insert own excerpts"
  on public.excerpts
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own excerpts" on public.excerpts;
create policy "Users can update own excerpts"
  on public.excerpts
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own excerpts" on public.excerpts;
create policy "Users can delete own excerpts"
  on public.excerpts
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 2. 摘录 <-> 生词双向关联表 public.excerpt_words
--    删除摘录仅级联删关联（不删词）；删除词仅级联删关联（不删摘录）
-- -----------------------------------------------------------------------------
create table if not exists public.excerpt_words (
  excerpt_id uuid not null references public.excerpts(id) on delete cascade,
  word_id uuid not null references public.words(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (excerpt_id, word_id)
);

create index if not exists idx_excerpt_words_word_id
  on public.excerpt_words (word_id);

alter table public.excerpt_words enable row level security;

revoke all on table public.excerpt_words from public, anon;
grant select, insert, delete on table public.excerpt_words to authenticated;

drop policy if exists "Users can read own excerpt_words" on public.excerpt_words;
create policy "Users can read own excerpt_words"
  on public.excerpt_words
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.excerpts as e
      where e.id = excerpt_words.excerpt_id
        and e.user_id = auth.uid()
    )
  );

drop policy if exists "Users can insert own excerpt_words" on public.excerpt_words;
create policy "Users can insert own excerpt_words"
  on public.excerpt_words
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.excerpts as e
      where e.id = excerpt_words.excerpt_id
        and e.user_id = auth.uid()
    )
    and exists (
      select 1
      from public.words as w
      where w.id = excerpt_words.word_id
        and w.user_id = auth.uid()
    )
  );

drop policy if exists "Users can delete own excerpt_words" on public.excerpt_words;
create policy "Users can delete own excerpt_words"
  on public.excerpt_words
  for delete
  to authenticated
  using (
    exists (
      select 1
      from public.excerpts as e
      where e.id = excerpt_words.excerpt_id
        and e.user_id = auth.uid()
    )
  );

-- -----------------------------------------------------------------------------
-- 3. Muse API 扩展 RPC：insert_excerpts_with_token_header(p_entries jsonb)
--    调用方式：POST {SUPABASE_URL}/rest/v1/rpc/insert_excerpts_with_token_header
--    Headers:
--      apikey: <anon/publishable key>
--      Authorization: Bearer <anon/publishable key>
--      x-trilex-token: <现有 Muse API 令牌明文>
--      Content-Type: application/json
--    Body: { "p_entries": [ ... ] }  (单次上限 50 条)
--    返回：{ inserted_excerpts, inserted_words, skipped_duplicates, skipped_invalid }
-- -----------------------------------------------------------------------------
create or replace function public.insert_excerpts_with_token_header(
  p_entries jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_now timestamptz := now();
  v_now_ms bigint := floor(extract(epoch from v_now) * 1000)::bigint;
  v_headers jsonb := '{}'::jsonb;
  v_clean_token text;
  v_hash text;
  v_token_id uuid;
  v_user_id uuid;
  v_entry jsonb;
  v_lang text;
  v_title text;
  v_original text;
  v_translation text;
  v_source text;
  v_note text;
  v_tags text[];
  v_tag_item text;
  v_gn_item jsonb;
  v_gn_point text;
  v_gn_expl text;
  v_gn_id text;
  v_grammar_notes jsonb;
  v_excerpt_id uuid;
  v_existing_excerpt_id uuid;
  v_word_entry jsonb;
  v_word_lang text;
  v_word_text text;
  v_word_row_id uuid;
  v_vocab_id text;
  v_default_meta jsonb;
  v_meta jsonb;
  v_default_fsrs jsonb;
  v_word_example text;
  v_word_translation text;
  v_word_source text;
  v_word_contexts jsonb;
  v_word_tags jsonb;
  v_word_data jsonb;
  v_inserted_excerpts int := 0;
  v_inserted_words int := 0;
  v_skipped_duplicates int := 0;
  v_skipped_invalid int := 0;
begin
  -- 1) 从 request.headers 读取 x-trilex-token，并复用 public.api_tokens SHA-256 校验逻辑
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  exception when others then
    v_headers := '{}'::jsonb;
  end;

  v_clean_token := btrim(coalesce(
    v_headers->>'x-trilex-token',
    v_headers->>'X-Trilex-Token',
    ''
  ));

  if v_clean_token = '' then
    raise exception 'Invalid or revoked API token' using errcode = '28000';
  end if;

  v_hash := encode(digest(convert_to(v_clean_token, 'UTF8'), 'sha256'), 'hex');

  select t.id, t.user_id
    into v_token_id, v_user_id
  from public.api_tokens as t
  where t.token_hash = v_hash
    and t.revoked_at is null
  limit 1;

  if not found then
    raise exception 'Invalid or revoked API token' using errcode = '28000';
  end if;

  update public.api_tokens
     set last_used_at = v_now
   where id = v_token_id;

  -- 2) 校验批量数组与上限（单次最多 50 条）
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'p_entries must be a JSON array' using errcode = '22023';
  end if;

  if jsonb_array_length(p_entries) > 50 then
    raise exception 'Batch size exceeds limit of 50 entries' using errcode = '22023';
  end if;

  -- 与 TriLex 前端及 insert_words_with_token 一致的 FSRS-6 初始状态
  v_default_fsrs := jsonb_build_object(
    'due', v_now_ms,
    'stability', 0,
    'difficulty', 0,
    'elapsed_days', 0,
    'scheduled_days', 0,
    'reps', 0,
    'lapses', 0,
    'state', 0
  );

  -- 3) 逐条解析摘录、写入 public.excerpts、入库/复用 words 并建立 excerpt_words 关联
  for v_entry in
    select value from jsonb_array_elements(p_entries)
  loop
    if v_entry is null or jsonb_typeof(v_entry) <> 'object' then
      v_skipped_invalid := v_skipped_invalid + 1;
      continue;
    end if;

    v_lang := lower(btrim(coalesce(v_entry->>'language', '')));
    v_original := btrim(replace(coalesce(v_entry->>'original_text', ''), E'\r\n', E'\n'));

    if v_lang not in ('ja', 'en', 'ko') or v_original = '' then
      v_skipped_invalid := v_skipped_invalid + 1;
      continue;
    end if;

    -- 幂等去重：同用户 + 同语种 + 相同归一化原文视为重复摘录，不重复入库
    v_existing_excerpt_id := null;
    select e.id
      into v_existing_excerpt_id
    from public.excerpts as e
    where e.user_id = v_user_id
      and e.language = v_lang
      and md5(btrim(replace(e.original_text, E'\r\n', E'\n'))) = md5(v_original)
      and btrim(replace(e.original_text, E'\r\n', E'\n')) = v_original
    limit 1;

    if v_existing_excerpt_id is not null then
      v_skipped_duplicates := v_skipped_duplicates + 1;
      continue;
    end if;

    v_title := nullif(btrim(coalesce(v_entry->>'title', '')), '');
    v_translation := nullif(btrim(replace(coalesce(v_entry->>'translation', ''), E'\r\n', E'\n')), '');
    v_source := nullif(btrim(coalesce(v_entry->>'source', '')), '');
    v_note := nullif(btrim(replace(coalesce(v_entry->>'note', ''), E'\r\n', E'\n')), '');

    -- 解析 tags 数组（去重、去空）
    v_tags := '{}'::text[];
    if (v_entry ? 'tags') and jsonb_typeof(v_entry->'tags') = 'array' then
      for v_tag_item in
        select btrim(value) from jsonb_array_elements_text(v_entry->'tags')
      loop
        if v_tag_item <> '' and not (v_tag_item = any(v_tags)) then
          v_tags := array_append(v_tags, v_tag_item);
        end if;
      end loop;
    end if;

    -- 解析 grammar_notes 数组：每项规范化为 {id, point, explanation}
    v_grammar_notes := '[]'::jsonb;
    if (v_entry ? 'grammar_notes') and jsonb_typeof(v_entry->'grammar_notes') = 'array' then
      for v_gn_item in
        select value from jsonb_array_elements(v_entry->'grammar_notes')
      loop
        if v_gn_item is null or jsonb_typeof(v_gn_item) <> 'object' then
          continue;
        end if;
        v_gn_point := btrim(coalesce(v_gn_item->>'point', ''));
        v_gn_expl := btrim(replace(coalesce(v_gn_item->>'explanation', ''), E'\r\n', E'\n'));
        if v_gn_point = '' and v_gn_expl = '' then
          continue;
        end if;
        v_gn_id := coalesce(
          nullif(btrim(coalesce(v_gn_item->>'id', '')), ''),
          'gn-' || left(replace(gen_random_uuid()::text, '-', ''), 12)
        );
        v_grammar_notes := v_grammar_notes || jsonb_build_array(
          jsonb_build_object(
            'id', v_gn_id,
            'point', v_gn_point,
            'explanation', v_gn_expl
          )
        );
      end loop;
    end if;

    -- 插入摘录
    insert into public.excerpts (
      user_id,
      language,
      title,
      original_text,
      translation,
      source,
      note,
      tags,
      grammar_notes,
      created_at,
      updated_at
    )
    values (
      v_user_id,
      v_lang,
      v_title,
      v_original,
      v_translation,
      v_source,
      v_note,
      v_tags,
      v_grammar_notes,
      v_now,
      v_now
    )
    returning id into v_excerpt_id;

    v_inserted_excerpts := v_inserted_excerpts + 1;

    -- 4) 处理关联生词：已有词仅建关联（不重复入库、不覆盖 FSRS 进度）；新词按极简格式入正式库并标 needs_completion=true
    if (v_entry ? 'words') and jsonb_typeof(v_entry->'words') = 'array' then
      for v_word_entry in
        select value from jsonb_array_elements(v_entry->'words')
      loop
        if v_word_entry is null or jsonb_typeof(v_word_entry) <> 'object' then
          continue;
        end if;

        v_word_lang := lower(btrim(coalesce(nullif(v_word_entry->>'language', ''), v_lang)));
        v_word_text := btrim(coalesce(v_word_entry->>'word', ''));

        if v_word_lang not in ('ja', 'en', 'ko') or v_word_text = '' then
          continue;
        end if;

        -- 先查已有词条（英文大小写不敏感，日/韩按去空白精确匹配）
        v_word_row_id := null;
        if v_word_lang = 'en' then
          select w.id
            into v_word_row_id
          from public.words as w
          where w.user_id = v_user_id
            and w.language = 'en'
            and lower(btrim(w.word)) = lower(v_word_text)
          limit 1;
        else
          select w.id
            into v_word_row_id
          from public.words as w
          where w.user_id = v_user_id
            and w.language = v_word_lang
            and btrim(w.word) = v_word_text
          limit 1;
        end if;

        -- 若词库尚无此词，则按 insert_words_with_token 极简格式入库（正式库 + needs_completion=true）
        if v_word_row_id is null then
          if v_word_lang = 'ja' then
            v_default_meta := jsonb_build_object(
              'kanji', '',
              'reading', '',
              'pitchAccent', '',
              'pos', '',
              'pairedVerb', ''
            );
          elsif v_word_lang = 'en' then
            v_default_meta := jsonb_build_object(
              'phonetic', '',
              'collocations', '[]'::jsonb,
              'register', 'neutral',
              'nuance', ''
            );
          else
            v_default_meta := jsonb_build_object(
              'baseForm', '',
              'actualPronunciation', '',
              'hanja', '',
              'pos', ''
            );
          end if;

          v_word_row_id := gen_random_uuid();
          v_vocab_id := 'w-' || left(replace(v_word_row_id::text, '-', ''), 12);

          v_word_example := nullif(btrim(coalesce(v_word_entry->>'example', '')), '');
          v_word_translation := nullif(btrim(coalesce(v_word_entry->>'translation', '')), '');
          v_word_source := coalesce(nullif(btrim(coalesce(v_word_entry->>'source', '')), ''), v_source);

          if v_word_example is not null then
            v_word_contexts := jsonb_build_array(
              jsonb_strip_nulls(
                jsonb_build_object(
                  'id', 'ctx-' || left(replace(gen_random_uuid()::text, '-', ''), 12),
                  'sentence', v_word_example,
                  'translation', v_word_translation,
                  'source', v_word_source,
                  'addedAt', v_now_ms
                )
              )
            );
          else
            v_word_contexts := '[]'::jsonb;
          end if;

          v_word_tags := case
            when jsonb_typeof(v_word_entry->'tags') = 'array' then v_word_entry->'tags'
            else '[]'::jsonb
          end;

          v_meta := case
            when jsonb_typeof(v_word_entry->'meta') = 'object' then v_default_meta || (v_word_entry->'meta')
            else v_default_meta
          end;

          v_word_data := jsonb_build_object(
            'id', v_vocab_id,
            'lang', v_word_lang,
            'term', v_word_text,
            'meaning', btrim(coalesce(v_word_entry->>'meaning', '')),
            'status', 'active',
            'encounterCount', 1,
            'contexts', v_word_contexts,
            'linkedIds', '[]'::jsonb,
            'tags', v_word_tags,
            'meta', v_meta,
            'fsrs', v_default_fsrs,
            'createdAt', v_now_ms,
            'updatedAt', v_now_ms,
            'needs_completion', true
          );

          insert into public.words (id, user_id, language, word, data, created_at, updated_at)
          values (v_word_row_id, v_user_id, v_word_lang, v_word_text, v_word_data, v_now, v_now)
          on conflict (user_id, language, word) do nothing;

          if found then
            v_inserted_words := v_inserted_words + 1;
          else
            -- 并发冲突回退查已有词 ID
            select w.id
              into v_word_row_id
            from public.words as w
            where w.user_id = v_user_id
              and w.language = v_word_lang
              and w.word = v_word_text
            limit 1;
          end if;
        end if;

        if v_word_row_id is not null then
          insert into public.excerpt_words (excerpt_id, word_id)
          values (v_excerpt_id, v_word_row_id)
          on conflict (excerpt_id, word_id) do nothing;
        end if;
      end loop;
    end if;
  end loop;

  return jsonb_build_object(
    'inserted_excerpts', v_inserted_excerpts,
    'inserted_words', v_inserted_words,
    'skipped_duplicates', v_skipped_duplicates,
    'skipped_invalid', v_skipped_invalid
  );
end;
$$;

revoke all on function public.insert_excerpts_with_token_header(jsonb) from public;
grant execute on function public.insert_excerpts_with_token_header(jsonb) to anon, authenticated;
