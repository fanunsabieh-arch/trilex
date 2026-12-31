-- =============================================================================
-- TriLex「两级词性分类 + 摘录置顶」迁移与 Muse API 扩展 SQL（幂等脚本，可重复执行）
--
-- 执行顺序（Supabase Dashboard -> SQL Editor -> Run）：
--   1. supabase/schema.sql             （若尚未执行：建 public.words 与 RLS）
--   2. supabase/supabase_muse_api.sql  （若尚未执行：建 public.api_tokens 与令牌 RPC）
--   3. supabase/supabase_excerpts.sql  （若尚未执行：建 public.excerpts、public.excerpt_words 与 RLS）
--   4. supabase/supabase_pos_pin.sql   （本文件：excerpts 加 pinned 列；升级/创建
--                                        insert_words_with_token_header、insert_words_with_token
--                                        与 insert_excerpts_with_token_header 支持 pos 与 pinned）
--
-- 数据安全保证：
--   - public.words 词条详情存于 data jsonb，新增 pos 无需改 words 表结构
--   - 不会修改、清空或重置任何现有词条、摘录、FSRS 复习进度、令牌数据
--   - 重复词跳过且绝不覆盖已有复习进度
--   - anon 角色依然禁止直写/直读 words、excerpts、excerpt_words、api_tokens
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. public.excerpts 新增 pinned 布尔字段（默认 false）与置顶排序索引
-- -----------------------------------------------------------------------------
alter table public.excerpts
  add column if not exists pinned boolean not null default false;

create index if not exists idx_excerpts_user_pinned_updated
  on public.excerpts (user_id, pinned desc, updated_at desc);

-- -----------------------------------------------------------------------------
-- 2. 内部辅助函数：规范化并校验词性数组 [{coarse, detail?}]
--    允许粗分：名词 / 动词 / 形容词 / 副词 / 短语 / 其他（同时兼容英文别名自动映射）
-- -----------------------------------------------------------------------------
create or replace function public.trilex_normalize_pos_jsonb(p_raw jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_item jsonb;
  v_raw_coarse text;
  v_coarse text;
  v_detail text;
  v_key text;
  v_seen text[] := '{}'::text[];
  v_result jsonb := '[]'::jsonb;
begin
  if p_raw is null or jsonb_typeof(p_raw) <> 'array' then
    return '[]'::jsonb;
  end if;

  for v_item in
    select value from jsonb_array_elements(p_raw)
  loop
    if v_item is null or jsonb_typeof(v_item) <> 'object' then
      continue;
    end if;

    v_raw_coarse := btrim(coalesce(v_item->>'coarse', ''));
    if v_raw_coarse = '' then
      continue;
    end if;

    v_coarse := case
      when v_raw_coarse in ('名词', '动词', '形容词', '副词', '短语', '其他') then v_raw_coarse
      when lower(v_raw_coarse) in ('noun', 'n', 'n.') or v_raw_coarse = '名' then '名词'
      when lower(v_raw_coarse) in ('verb', 'v', 'v.', 'vt', 'vi') or v_raw_coarse = '动' then '动词'
      when lower(v_raw_coarse) in ('adjective', 'adj', 'adj.', 'a.') or v_raw_coarse = '形' then '形容词'
      when lower(v_raw_coarse) in ('adverb', 'adv', 'adv.') or v_raw_coarse = '副' then '副词'
      when lower(v_raw_coarse) in ('phrase', 'expr', 'expression', 'idiom', 'phr', 'phr.')
        or v_raw_coarse in ('惯用表达', '惯用语', '惯用句', '词组', '詞組') then '短语'
      when lower(v_raw_coarse) in ('other', 'others') then '其他'
      else null
    end;

    if v_coarse is null then
      continue;
    end if;

    v_detail := nullif(btrim(coalesce(v_item->>'detail', '')), '');
    if v_detail = v_coarse then
      v_detail := null;
    end if;

    v_key := v_coarse || '::' || coalesce(v_detail, '');
    if v_key = any(v_seen) then
      continue;
    end if;
    v_seen := array_append(v_seen, v_key);

    if v_detail is not null then
      v_result := v_result || jsonb_build_array(
        jsonb_build_object('coarse', v_coarse, 'detail', v_detail)
      );
    else
      v_result := v_result || jsonb_build_array(
        jsonb_build_object('coarse', v_coarse)
      );
    end if;
  end loop;

  return v_result;
end;
$$;

revoke all on function public.trilex_normalize_pos_jsonb(jsonb) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Muse API 词条入库 RPC（Header 传令牌）：insert_words_with_token_header(p_entries jsonb)
--    复用 public.api_tokens 与 x-trilex-token 校验；支持可选 pos 数组；重复词跳过不覆盖进度
-- -----------------------------------------------------------------------------
create or replace function public.insert_words_with_token_header(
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
  v_pos jsonb;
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
  -- 1) 读取并校验 x-trilex-token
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

  -- 2) 校验批量数组与上限（单次最多 100 条）
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'p_entries must be a JSON array' using errcode = '22023';
  end if;

  if jsonb_array_length(p_entries) > 100 then
    raise exception 'Batch size exceeds limit of 100 entries' using errcode = '22023';
  end if;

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

  for v_entry in
    select value from jsonb_array_elements(p_entries)
  loop
    if v_entry is null or jsonb_typeof(v_entry) <> 'object' then
      v_skipped_invalid := v_skipped_invalid || to_jsonb(coalesce(v_entry::text, '<null>'));
      continue;
    end if;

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

    -- 规范化可选 pos 字段（兼容顶层 entry.pos 或 data.pos）
    v_pos := public.trilex_normalize_pos_jsonb(
      coalesce(
        case when (v_entry ? 'pos') then v_entry->'pos' else null end,
        case when v_raw_data is not null and (v_raw_data ? 'pos') then v_raw_data->'pos' else null end
      )
    );

    v_row_id := gen_random_uuid();
    v_vocab_id := 'w-' || left(replace(v_row_id::text, '-', ''), 12);

    if v_raw_data is not null then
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

    -- 仅当传入了有效 pos 数组时写入 data.pos；未传则交由前端补全流程自动推断
    if jsonb_array_length(v_pos) > 0 then
      v_data := v_data || jsonb_build_object('pos', v_pos);
    else
      v_data := v_data - 'pos';
    end if;

    -- 英文按大小写不敏感去重，绝不覆盖已有进度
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

revoke all on function public.insert_words_with_token_header(jsonb) from public;
grant execute on function public.insert_words_with_token_header(jsonb) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. 同步升级旧版 Body 传令牌 RPC：insert_words_with_token(p_token, p_entries) 同样支持 pos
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
  v_pos jsonb;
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

  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'p_entries must be a JSON array' using errcode = '22023';
  end if;

  if jsonb_array_length(p_entries) > 100 then
    raise exception 'Batch size exceeds limit of 100 entries' using errcode = '22023';
  end if;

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

  for v_entry in
    select value from jsonb_array_elements(p_entries)
  loop
    if v_entry is null or jsonb_typeof(v_entry) <> 'object' then
      v_skipped_invalid := v_skipped_invalid || to_jsonb(coalesce(v_entry::text, '<null>'));
      continue;
    end if;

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

    if v_lang = 'ja' then
      v_default_meta := jsonb_build_object('kanji', '', 'reading', '', 'pitchAccent', '', 'pos', '', 'pairedVerb', '');
    elsif v_lang = 'en' then
      v_default_meta := jsonb_build_object('phonetic', '', 'collocations', '[]'::jsonb, 'register', 'neutral', 'nuance', '');
    else
      v_default_meta := jsonb_build_object('baseForm', '', 'actualPronunciation', '', 'hanja', '', 'pos', '');
    end if;

    v_pos := public.trilex_normalize_pos_jsonb(
      coalesce(
        case when (v_entry ? 'pos') then v_entry->'pos' else null end,
        case when v_raw_data is not null and (v_raw_data ? 'pos') then v_raw_data->'pos' else null end
      )
    );

    v_row_id := gen_random_uuid();
    v_vocab_id := 'w-' || left(replace(v_row_id::text, '-', ''), 12);

    if v_raw_data is not null then
      v_vocab_id := coalesce(nullif(btrim(v_raw_data->>'id'), ''), v_vocab_id);
      v_status := case when (v_raw_data->>'status') in ('inbox', 'active', 'archived') then v_raw_data->>'status' else 'active' end;
      v_encounter := case when jsonb_typeof(v_raw_data->'encounterCount') = 'number' and floor((v_raw_data->>'encounterCount')::numeric)::int >= 1 then floor((v_raw_data->>'encounterCount')::numeric)::int else 1 end;
      v_contexts := case when jsonb_typeof(v_raw_data->'contexts') = 'array' then v_raw_data->'contexts' else '[]'::jsonb end;
      v_linked_ids := case when jsonb_typeof(v_raw_data->'linkedIds') = 'array' then v_raw_data->'linkedIds' else '[]'::jsonb end;
      v_tags := case when jsonb_typeof(v_raw_data->'tags') = 'array' then v_raw_data->'tags' else '[]'::jsonb end;
      v_meta := case when jsonb_typeof(v_raw_data->'meta') = 'object' then v_default_meta || (v_raw_data->'meta') else v_default_meta end;
      v_fsrs := case when jsonb_typeof(v_raw_data->'fsrs') = 'object' and (v_raw_data->'fsrs' ? 'due') and jsonb_typeof(v_raw_data->'fsrs'->'due') = 'number' then v_default_fsrs || (v_raw_data->'fsrs') else v_default_fsrs end;
      v_created_ms := case when jsonb_typeof(v_raw_data->'createdAt') = 'number' then floor((v_raw_data->>'createdAt')::numeric)::bigint else v_now_ms end;
      v_updated_ms := case when jsonb_typeof(v_raw_data->'updatedAt') = 'number' then floor((v_raw_data->>'updatedAt')::numeric)::bigint else v_now_ms end;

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
      v_tags := case when jsonb_typeof(v_entry->'tags') = 'array' then v_entry->'tags' else '[]'::jsonb end;
      v_meta := case when jsonb_typeof(v_entry->'meta') = 'object' then v_default_meta || (v_entry->'meta') else v_default_meta end;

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

    if jsonb_array_length(v_pos) > 0 then
      v_data := v_data || jsonb_build_object('pos', v_pos);
    else
      v_data := v_data - 'pos';
    end if;

    if v_lang = 'en' and exists (
      select 1 from public.words as w
      where w.user_id = v_user_id and w.language = 'en' and lower(btrim(w.word)) = lower(v_word)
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

-- -----------------------------------------------------------------------------
-- 5. 升级 Muse 摘录入库 RPC：insert_excerpts_with_token_header(p_entries jsonb)
--    新增支持：
--      - 摘录可选 pinned 布尔字段（默认 false）
--      - 摘录 words 内各词可选 pos 数组（新词入库写入 data.pos；已有词仅建关联不覆盖进度）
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
  v_pinned boolean;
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
  v_word_pos jsonb;
  v_word_data jsonb;
  v_inserted_excerpts int := 0;
  v_inserted_words int := 0;
  v_skipped_duplicates int := 0;
  v_skipped_invalid int := 0;
begin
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

  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'p_entries must be a JSON array' using errcode = '22023';
  end if;

  if jsonb_array_length(p_entries) > 50 then
    raise exception 'Batch size exceeds limit of 50 entries' using errcode = '22023';
  end if;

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
    v_pinned := case
      when jsonb_typeof(v_entry->'pinned') = 'boolean' then (v_entry->>'pinned')::boolean
      else false
    end;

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
      pinned,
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
      v_pinned,
      v_now,
      v_now
    )
    returning id into v_excerpt_id;

    v_inserted_excerpts := v_inserted_excerpts + 1;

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

          v_word_pos := public.trilex_normalize_pos_jsonb(
            case when (v_word_entry ? 'pos') then v_word_entry->'pos' else null end
          );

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

          if jsonb_array_length(v_word_pos) > 0 then
            v_word_data := v_word_data || jsonb_build_object('pos', v_word_pos);
          end if;

          insert into public.words (id, user_id, language, word, data, created_at, updated_at)
          values (v_word_row_id, v_user_id, v_word_lang, v_word_text, v_word_data, v_now, v_now)
          on conflict (user_id, language, word) do nothing;

          if found then
            v_inserted_words := v_inserted_words + 1;
          else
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
