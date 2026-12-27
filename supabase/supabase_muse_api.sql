-- =============================================================================
-- TriLex Muse API 直写入库 SQL（幂等脚本，可重复执行）
-- 前置条件：已运行 supabase/schema.sql（已存在 public.words 表与 RLS）
-- 使用方式：整段粘贴到 Supabase Dashboard -> SQL Editor -> Run 执行即可
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. 令牌表 public.api_tokens（只存 SHA-256 哈希，绝不存明文）
-- -----------------------------------------------------------------------------
create table if not exists public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null default 'Muse',
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists idx_api_tokens_user_created
  on public.api_tokens (user_id, created_at desc);

alter table public.api_tokens enable row level security;

-- 严格禁止 anon 与 authenticated 直接读写 api_tokens 表（防止任何途径泄露 token_hash）
-- 所有令牌操作仅通过下方 SECURITY DEFINER RPC 完成
revoke all on table public.api_tokens from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. 登录用户专用 RPC：生成令牌（32 字节随机数 base64url，仅返回明文一次）
-- -----------------------------------------------------------------------------
create or replace function public.create_api_token(label text default 'Muse')
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_user_id uuid := auth.uid();
  v_label text;
  v_token text;
  v_hash text;
  v_id uuid;
  v_created_at timestamptz;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  v_label := coalesce(nullif(btrim(create_api_token.label), ''), 'Muse');
  if char_length(v_label) > 64 then
    v_label := left(v_label, 64);
  end if;

  -- 生成 32 字节（256-bit）密码学随机数，编码为无填充 base64url 字符串（43 字符）
  v_token := translate(
    rtrim(
      replace(replace(encode(gen_random_bytes(32), 'base64'), E'\n', ''), E'\r', ''),
      '='
    ),
    '+/',
    '-_'
  );

  v_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  insert into public.api_tokens (user_id, label, token_hash)
  values (v_user_id, v_label, v_hash)
  returning public.api_tokens.id, public.api_tokens.created_at
    into v_id, v_created_at;

  -- 明文仅在此处返回一次，数据库不存储明文
  return jsonb_build_object(
    'id', v_id,
    'label', v_label,
    'token', v_token,
    'created_at', v_created_at
  );
end;
$$;

revoke all on function public.create_api_token(text) from public, anon;
grant execute on function public.create_api_token(text) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 登录用户专用 RPC：列出自己的令牌（不返回 token_hash）
-- -----------------------------------------------------------------------------
create or replace function public.list_api_tokens()
returns table (
  id uuid,
  label text,
  created_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  is_revoked boolean
)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  return query
  select
    t.id,
    t.label,
    t.created_at,
    t.last_used_at,
    t.revoked_at,
    (t.revoked_at is not null) as is_revoked
  from public.api_tokens as t
  where t.user_id = v_user_id
  order by (t.revoked_at is not null) asc, t.created_at desc;
end;
$$;

revoke all on function public.list_api_tokens() from public, anon;
grant execute on function public.list_api_tokens() to authenticated;

-- -----------------------------------------------------------------------------
-- 4. 登录用户专用 RPC：吊销自己的令牌
-- -----------------------------------------------------------------------------
create or replace function public.revoke_api_token(id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_user_id uuid := auth.uid();
  v_revoked_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  update public.api_tokens as t
     set revoked_at = now()
   where t.id = revoke_api_token.id
     and t.user_id = v_user_id
     and t.revoked_at is null
  returning t.id into v_revoked_id;

  return jsonb_build_object(
    'revoked', (v_revoked_id is not null),
    'id', revoke_api_token.id
  );
end;
$$;

revoke all on function public.revoke_api_token(uuid) from public, anon;
grant execute on function public.revoke_api_token(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. 外部入库 RPC：insert_words_with_token(p_token, p_entries)
--    调用方式：POST {SUPABASE_URL}/rest/v1/rpc/insert_words_with_token
--    Headers: apikey: <anon key>, Authorization: Bearer <anon key>
-- -----------------------------------------------------------------------------
create or replace function public.insert_words_with_token(
  p_token text,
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
  v_clean_token text;
  v_hash text;
  v_token_id uuid;
  v_user_id uuid;
  v_entry jsonb;
  v_lang text;
  v_word text;
  v_row_id uuid;
  v_vocab_id text;
  v_raw_data jsonb;
  v_data jsonb;
  v_default_meta jsonb;
  v_meta jsonb;
  v_default_fsrs jsonb;
  v_fsrs jsonb;
  v_contexts jsonb;
  v_example text;
  v_translation text;
  v_source text;
  v_tags jsonb;
  v_linked_ids jsonb;
  v_status text;
  v_encounter int;
  v_created_ms bigint;
  v_updated_ms bigint;
  v_inserted_id uuid;
  v_inserted int := 0;
  v_skipped_dups jsonb := '[]'::jsonb;
  v_skipped_invalid jsonb := '[]'::jsonb;
begin
  -- 1) 校验令牌（不区分不存在与已吊销，统一报错防信息泄露）
  v_clean_token := btrim(coalesce(p_token, ''));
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

  -- 2) 校验批量数组与上限（单次最多 100 条）
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'p_entries must be a JSON array' using errcode = '22023';
  end if;

  if jsonb_array_length(p_entries) > 100 then
    raise exception 'Batch size exceeds limit of 100 entries' using errcode = '22023';
  end if;

  -- 与 TriLex 前端 createInitialFsrs(nowMs) 完全一致的 FSRS-6 初始状态（立即到期）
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

  -- 3) 逐条解析、校验、构建兼容 VocabItem 的 data JSONB 并幂等入库
  for v_entry in
    select value from jsonb_array_elements(p_entries)
  loop
    if v_entry is null or jsonb_typeof(v_entry) <> 'object' then
      v_skipped_invalid := v_skipped_invalid || to_jsonb(coalesce(v_entry::text, '<null>'));
      continue;
    end if;

    -- 若提供了 data 字段，它必须是 JSON 对象
    if (v_entry ? 'data') and jsonb_typeof(v_entry->'data') <> 'object' then
      v_skipped_invalid := v_skipped_invalid || to_jsonb(coalesce(nullif(btrim(v_entry->>'word'), ''), v_entry::text));
      continue;
    end if;

    v_raw_data := case when (v_entry ? 'data') then v_entry->'data' else null end;

    v_lang := lower(btrim(coalesce(
      v_entry->>'language',
      case when v_raw_data is not null then v_raw_data->>'lang' else null end,
      ''
    )));

    v_word := btrim(coalesce(
      v_entry->>'word',
      case when v_raw_data is not null then v_raw_data->>'term' else null end,
      ''
    ));

    if v_lang not in ('ja', 'en', 'ko') or v_word = '' then
      v_skipped_invalid := v_skipped_invalid || to_jsonb(coalesce(nullif(v_word, ''), v_entry::text));
      continue;
    end if;

    -- 语种专属默认 meta（与 src/types/vocab.ts createEmptyMeta 保持一致）
    if v_lang = 'ja' then
      v_default_meta := jsonb_build_object(
        'kanji', '',
        'reading', '',
        'pitchAccent', '',
        'pos', '',
        'pairedVerb', ''
      );
    elsif v_lang = 'en' then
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

    v_row_id := gen_random_uuid();
    v_vocab_id := 'w-' || left(replace(v_row_id::text, '-', ''), 12);

    if v_raw_data is not null then
      -- ================= 完整格式（与 TriLex 导出 JSON 单条词条一致） =================
      v_vocab_id := coalesce(nullif(btrim(v_raw_data->>'id'), ''), v_vocab_id);

      v_status := case
        when (v_raw_data->>'status') in ('inbox', 'active', 'archived') then v_raw_data->>'status'
        else 'active'
      end;

      v_encounter := case
        when jsonb_typeof(v_raw_data->'encounterCount') = 'number'
         and floor((v_raw_data->>'encounterCount')::numeric)::int >= 1
        then floor((v_raw_data->>'encounterCount')::numeric)::int
        else 1
      end;

      v_contexts := case
        when jsonb_typeof(v_raw_data->'contexts') = 'array' then v_raw_data->'contexts'
        else '[]'::jsonb
      end;

      v_linked_ids := case
        when jsonb_typeof(v_raw_data->'linkedIds') = 'array' then v_raw_data->'linkedIds'
        else '[]'::jsonb
      end;

      v_tags := case
        when jsonb_typeof(v_raw_data->'tags') = 'array' then v_raw_data->'tags'
        else '[]'::jsonb
      end;

      v_meta := case
        when jsonb_typeof(v_raw_data->'meta') = 'object' then v_default_meta || (v_raw_data->'meta')
        else v_default_meta
      end;

      v_fsrs := case
        when jsonb_typeof(v_raw_data->'fsrs') = 'object'
         and (v_raw_data->'fsrs' ? 'due')
         and jsonb_typeof(v_raw_data->'fsrs'->'due') = 'number'
        then v_default_fsrs || (v_raw_data->'fsrs')
        else v_default_fsrs
      end;

      v_created_ms := case
        when jsonb_typeof(v_raw_data->'createdAt') = 'number'
        then floor((v_raw_data->>'createdAt')::numeric)::bigint
        else v_now_ms
      end;

      v_updated_ms := case
        when jsonb_typeof(v_raw_data->'updatedAt') = 'number'
        then floor((v_raw_data->>'updatedAt')::numeric)::bigint
        else v_now_ms
      end;

      v_data := v_raw_data || jsonb_build_object(
        'id', v_vocab_id,
        'lang', v_lang,
        'term', coalesce(nullif(btrim(v_raw_data->>'term'), ''), v_word),
        'meaning', btrim(coalesce(v_raw_data->>'meaning', v_entry->>'meaning', '')),
        'status', v_status,
        'encounterCount', v_encounter,
        'contexts', v_contexts,
        'linkedIds', v_linked_ids,
        'tags', v_tags,
        'meta', v_meta,
        'fsrs', v_fsrs,
        'createdAt', v_created_ms,
        'updatedAt', v_updated_ms
      );
    else
      -- ================= 极简格式（自动标记 needs_completion=true） =================
      v_example := nullif(btrim(coalesce(v_entry->>'example', '')), '');
      v_translation := nullif(btrim(coalesce(v_entry->>'translation', '')), '');
      v_source := nullif(btrim(coalesce(v_entry->>'source', '')), '');

      if v_example is not null then
        v_contexts := jsonb_build_array(
          jsonb_strip_nulls(
            jsonb_build_object(
              'id', 'ctx-' || left(replace(gen_random_uuid()::text, '-', ''), 12),
              'sentence', v_example,
              'translation', v_translation,
              'source', v_source,
              'addedAt', v_now_ms
            )
          )
        );
      else
        v_contexts := '[]'::jsonb;
      end if;

      v_tags := case
        when jsonb_typeof(v_entry->'tags') = 'array' then v_entry->'tags'
        else '[]'::jsonb
      end;

      v_meta := case
        when jsonb_typeof(v_entry->'meta') = 'object' then v_default_meta || (v_entry->'meta')
        else v_default_meta
      end;

      v_data := jsonb_build_object(
        'id', v_vocab_id,
        'lang', v_lang,
        'term', v_word,
        'meaning', btrim(coalesce(v_entry->>'meaning', '')),
        'status', 'active',
        'encounterCount', 1,
        'contexts', v_contexts,
        'linkedIds', '[]'::jsonb,
        'tags', v_tags,
        'meta', v_meta,
        'fsrs', v_default_fsrs,
        'createdAt', v_now_ms,
        'updatedAt', v_now_ms,
        'needs_completion', true
      );
    end if;

    -- 英文按大小写不敏感去重，避免 "Luminous" 与 "luminous" 重复入库
    if v_lang = 'en' and exists (
      select 1
      from public.words as w
      where w.user_id = v_user_id
        and w.language = 'en'
        and lower(btrim(w.word)) = lower(v_word)
    ) then
      v_skipped_dups := v_skipped_dups || to_jsonb(v_word);
      continue;
    end if;

    v_inserted_id := null;
    insert into public.words (id, user_id, language, word, data, created_at, updated_at)
    values (v_row_id, v_user_id, v_lang, v_word, v_data, v_now, v_now)
    on conflict (user_id, language, word) do nothing
    returning id into v_inserted_id;

    if not found then
      v_skipped_dups := v_skipped_dups || to_jsonb(v_word);
    else
      v_inserted := v_inserted + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'inserted', v_inserted,
    'skipped_duplicates', v_skipped_dups,
    'skipped_invalid', v_skipped_invalid
  );
end;
$$;

revoke all on function public.insert_words_with_token(text, jsonb) from public;
grant execute on function public.insert_words_with_token(text, jsonb) to anon, authenticated;
