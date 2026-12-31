import {
  POS_COARSE_LIST,
  type JaMeta,
  type KoMeta,
  type Lang,
  type PosCoarse,
  type PosTag,
  type VocabItem,
} from '../types/vocab';

const COARSE_SET = new Set<string>(POS_COARSE_LIST);

const COARSE_ORDER: Record<PosCoarse, number> = {
  短语: 0,
  动词: 1,
  名词: 2,
  形容词: 3,
  副词: 4,
  其他: 5,
};

/**
 * Language-specific detail presets for manual POS editing in QuickCaptureSheet.
 */
export const POS_DETAIL_PRESETS: Record<Lang, Record<PosCoarse, readonly string[]>> = {
  ja: {
    动词: [
      '五段·自动',
      '五段·他动',
      '五段·自他',
      '一段·自动',
      '一段·他动',
      '一段·自他',
      'サ変·自动',
      'サ変·他动',
      'サ変·自他',
      'サ変',
      'カ変·自动',
      '五段动词',
      '一段动词',
    ],
    形容词: ['い形容词', 'な形容词'],
    名词: [],
    副词: [],
    短语: ['惯用短语', '语法表达'],
    其他: ['接续词', '感叹词', '代词', '助词', '连体词'],
  },
  en: {
    名词: ['可数名词', '不可数名词', '可数/不可数'],
    动词: ['及物动词', '不及物动词', '及物/不及物'],
    形容词: [],
    副词: [],
    短语: ['动词短语', '习惯用语', '介词短语'],
    其他: ['介词', '连词', '代词', '限定词', '感叹词'],
  },
  ko: {
    动词: ['活用词', '自动词', '他动词'],
    形容词: ['活用词'],
    名词: ['汉字词', '固有词', '外来语', '依存名词'],
    副词: [],
    短语: ['惯用语', '语法表达'],
    其他: ['助词', '冠词', '代词', '数词', '感叹词'],
  },
};

export function normalizePosCoarse(raw: unknown): PosCoarse | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (COARSE_SET.has(s)) return s as PosCoarse;

  const lower = s.toLowerCase();
  if (lower === 'noun' || lower === 'n' || lower === 'n.' || s === '名') return '名词';
  if (lower === 'verb' || lower === 'v' || lower === 'v.' || lower === 'vt' || lower === 'vi' || s === '动') {
    return '动词';
  }
  if (lower === 'adjective' || lower === 'adj' || lower === 'adj.' || lower === 'a.' || s === '形') {
    return '形容词';
  }
  if (lower === 'adverb' || lower === 'adv' || lower === 'adv.' || s === '副') return '副词';
  if (
    lower === 'phrase' ||
    lower === 'expr' ||
    lower === 'expression' ||
    lower === 'idiom' ||
    lower === 'phr' ||
    lower === 'phr.' ||
    s === '惯用表达' ||
    s === '惯用语' ||
    s === '惯用句' ||
    s === '詞組' ||
    s === '词组'
  ) {
    return '短语';
  }
  if (lower === 'other' || lower === 'others') return '其他';
  return null;
}

export function normalizePosDetail(detail: unknown, coarse?: PosCoarse): string | undefined {
  if (typeof detail !== 'string') return undefined;
  let d = detail.trim();
  if (!d) return undefined;

  // Normalize Japanese legacy/variant detail spellings
  d = d
    .replace(/イ形容词|い形(?:容词)?$/g, 'い形容词')
    .replace(/ナ形容词|な形(?:容词)?$|形容动词|形動|形动/g, 'な形容词')
    .replace(/サ变动词|サ変動詞|サ变/g, 'サ変')
    .replace(/カ变动词|カ変動詞|カ变/g, 'カ変')
    .replace(/五段动词·/g, '五段·')
    .replace(/一段动词·/g, '一段·')
    .replace(/·自动词/g, '·自动')
    .replace(/·他动词/g, '·他动')
    .replace(/·自他动词/g, '·自他');

  // Avoid redundant detail identical to coarse (e.g. { coarse: '名词', detail: '名词' })
  if (coarse && d === coarse) return undefined;
  return d || undefined;
}

/**
 * Validate, normalize, and deduplicate a list of PosTag entries.
 */
export function normalizePosList(raw: unknown): PosTag[] {
  if (!Array.isArray(raw)) return [];
  const parsed: PosTag[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const coarse = normalizePosCoarse(obj.coarse);
    if (!coarse) continue;
    const detail = normalizePosDetail(obj.detail, coarse);
    parsed.push(detail ? { coarse, detail } : { coarse });
  }

  return mergePosLists(parsed);
}

/**
 * Smartly merge multiple PosTag lists:
 * - Deduplicates identical tags
 * - Drops bare coarse tag when a more specific detail tag for the same coarse exists
 * - Merges complementary JA verb transitivity (五段·自动 + 五段·他动 -> 五段·自他)
 * - Merges complementary EN countability/transitivity (可数名词 + 不可数名词 -> 可数/不可数)
 * - Drops bare "其他" when concrete POS tags exist
 */
export function mergePosLists(...lists: Array<PosTag[] | undefined>): PosTag[] {
  const flat: PosTag[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || !COARSE_SET.has(item.coarse)) continue;
      const detail = normalizePosDetail(item.detail, item.coarse);
      flat.push(detail ? { coarse: item.coarse, detail } : { coarse: item.coarse });
    }
  }
  if (flat.length === 0) return [];

  // Deduplicate exact pairs
  const seen = new Set<string>();
  let result: PosTag[] = [];
  for (const tag of flat) {
    const key = `${tag.coarse}::${tag.detail ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }

  // Merge complementary JA verb transitivity for same conjugation class (e.g. 五段·自动 + 五段·他动 -> 五段·自他)
  for (const cls of ['五段', '一段', 'サ変', 'カ変']) {
    const hasAuto = result.some((t) => t.coarse === '动词' && t.detail === `${cls}·自动`);
    const hasTrans = result.some((t) => t.coarse === '动词' && t.detail === `${cls}·他动`);
    const hasBoth = result.some((t) => t.coarse === '动词' && t.detail === `${cls}·自他`);
    if ((hasAuto && hasTrans) || hasBoth) {
      result = result.filter(
        (t) =>
          !(
            t.coarse === '动词' &&
            (t.detail === `${cls}·自动` ||
              t.detail === `${cls}·他动` ||
              t.detail === `${cls}动词` ||
              t.detail === cls)
          ),
      );
      if (!result.some((t) => t.coarse === '动词' && t.detail === `${cls}·自他`)) {
        result.push({ coarse: '动词', detail: `${cls}·自他` });
      }
    } else if (hasAuto || hasTrans) {
      // Drop less-specific bare class tag like "五段动词" / "サ変" when transitivity is known
      result = result.filter(
        (t) => !(t.coarse === '动词' && (t.detail === `${cls}动词` || t.detail === cls)),
      );
    }
  }

  // Merge complementary EN countability
  const hasCountable = result.some((t) => t.coarse === '名词' && t.detail === '可数名词');
  const hasUncountable = result.some((t) => t.coarse === '名词' && t.detail === '不可数名词');
  const hasBothCount = result.some((t) => t.coarse === '名词' && t.detail === '可数/不可数');
  if ((hasCountable && hasUncountable) || hasBothCount) {
    result = result.filter(
      (t) =>
        !(t.coarse === '名词' && (t.detail === '可数名词' || t.detail === '不可数名词')),
    );
    if (!result.some((t) => t.coarse === '名词' && t.detail === '可数/不可数')) {
      result.push({ coarse: '名词', detail: '可数/不可数' });
    }
  }

  // Merge complementary EN verb transitivity
  const hasVt = result.some((t) => t.coarse === '动词' && t.detail === '及物动词');
  const hasVi = result.some((t) => t.coarse === '动词' && t.detail === '不及物动词');
  const hasVtVi = result.some((t) => t.coarse === '动词' && t.detail === '及物/不及物');
  if ((hasVt && hasVi) || hasVtVi) {
    result = result.filter(
      (t) =>
        !(t.coarse === '动词' && (t.detail === '及物动词' || t.detail === '不及物动词')),
    );
    if (!result.some((t) => t.coarse === '动词' && t.detail === '及物/不及物')) {
      result.push({ coarse: '动词', detail: '及物/不及物' });
    }
  }

  // Drop bare coarse tag when a detailed tag for the same coarse already exists
  const coarseWithDetail = new Set(result.filter((t) => Boolean(t.detail)).map((t) => t.coarse));
  result = result.filter((t) => Boolean(t.detail) || !coarseWithDetail.has(t.coarse));

  // Drop bare "其他" if any concrete POS exists
  if (result.some((t) => t.coarse !== '其他')) {
    result = result.filter((t) => !(t.coarse === '其他' && !t.detail));
  }

  // Stable deterministic ordering (primary classes first, no flicker)
  return result.sort((a, b) => COARSE_ORDER[a.coarse] - COARSE_ORDER[b.coarse]);
}

export function formatPosTagLabel(tag: PosTag): string {
  return tag.detail ? `${tag.coarse} / ${tag.detail}` : tag.coarse;
}

export function formatPosTagCompact(tag: PosTag): string {
  if (!tag.detail) return tag.coarse;
  if (tag.detail === '活用词') return `${tag.coarse}·活用`;
  return tag.detail;
}

export function posTagsToLegacyMetaString(tags?: PosTag[]): string | undefined {
  if (!tags || tags.length === 0) return undefined;
  return tags.map(formatPosTagLabel).join(' / ');
}

export function isOnlyFallbackOtherPos(pos?: PosTag[]): boolean {
  if (!pos || pos.length === 0) return true;
  return pos.length === 1 && pos[0].coarse === '其他' && !pos[0].detail;
}

export function arePosListsEqual(a?: PosTag[], b?: PosTag[]): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i += 1) {
    if (listA[i].coarse !== listB[i].coarse || (listA[i].detail ?? '') !== (listB[i].detail ?? '')) {
      return false;
    }
  }
  return true;
}

// ================= Phrase Heuristics =================

const JA_PHRASE_PATTERN_RE =
  /(?:という|わけではない|わけにはいかない|とは限らない|に違いない|にちがいない|てたまらない|てしょうがない|てしかたがない|ざるを得ない|にもかかわらず|について|によって|にとって|にかけて|において|をめぐって|をもとに|をはじめ|をきっかけに|ことから|ものがある|ことになる|ようにする|ようになる)/;

const JA_PARTICLE_EXPRESSION_RE =
  /[\u4E00-\u9FFF\u30A0-\u30FF][\u4E00-\u9FFF\u3040-\u30FF]*[をがにへでと][\u4E00-\u9FFF\u3040-\u309F]{2,}/;

export function looksLikeJapanesePhrase(term: string): boolean {
  const clean = term.trim();
  if (!clean) return false;
  if (/[〜～…]/.test(clean)) return true;
  if (/\s/.test(clean) && clean.length >= 4) return true;
  if (JA_PHRASE_PATTERN_RE.test(clean)) return true;
  if (clean.length >= 4 && JA_PARTICLE_EXPRESSION_RE.test(clean)) {
    // Avoid false positive on normal single words ending with の/に/で nouns unless clearly multi-word verbal/idiomatic phrase
    if (clean.includes('を')) return true;
    if (/[がにへで][^\s]{2,}[るうくぐすつぬぶむい]$/.test(clean)) return true;
  }
  return false;
}

export function looksLikeEnglishPhrase(term: string): boolean {
  const clean = term.trim();
  if (!clean) return false;
  const words = clean.split(/\s+/).filter(Boolean);
  return words.length >= 2;
}

export function looksLikeKoreanPhrase(term: string): boolean {
  const clean = term.trim();
  if (!clean) return false;
  const words = clean.split(/\s+/).filter(Boolean);
  return words.length >= 2;
}

// ================= Japanese Dictionary POS Parsers =================

function buildJaVerbTag(
  verbClass: '五段' | '一段' | 'サ変' | 'カ変' | null,
  isIntrans: boolean,
  isTrans: boolean,
): PosTag {
  const transLabel =
    isIntrans && isTrans ? '自他' : isIntrans ? '自动' : isTrans ? '他动' : null;
  if (verbClass) {
    if (transLabel) return { coarse: '动词', detail: `${verbClass}·${transLabel}` };
    if (verbClass === '五段') return { coarse: '动词', detail: '五段动词' };
    if (verbClass === '一段') return { coarse: '动词', detail: '一段动词' };
    return { coarse: '动词', detail: verbClass };
  }
  if (transLabel === '自他') return { coarse: '动词', detail: '自他动词' };
  if (transLabel === '自动') return { coarse: '动词', detail: '自动词' };
  if (transLabel === '他动') return { coarse: '动词', detail: '他动词' };
  return { coarse: '动词' };
}

function flattenJotobaValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (!val || typeof val !== 'object') return '';
  return Object.entries(val as Record<string, unknown>)
    .map(([k, v]) => `${k}:${flattenJotobaValue(v)}`)
    .join(' ');
}

/**
 * Parse structured PosTag[] across ALL senses of a Jotoba word entry.
 */
export function parseJotobaPosTags(
  senses?: Array<{ pos?: unknown[] }>,
  term?: string,
): PosTag[] {
  if (!Array.isArray(senses) || senses.length === 0) {
    return term && looksLikeJapanesePhrase(term) ? [{ coarse: '短语' }] : [];
  }

  const tags: PosTag[] = [];
  if (term && looksLikeJapanesePhrase(term)) {
    return [{ coarse: '短语' }];
  }

  for (const sense of senses) {
    const posList = sense.pos;
    if (!Array.isArray(posList) || posList.length === 0) continue;

    let senseIsExpr = false;
    let verbClass: '五段' | '一段' | 'サ変' | 'カ変' | null = null;
    let isTrans = false;
    let isIntrans = false;
    let sawVerb = false;
    const senseOtherTags: PosTag[] = [];

    for (const raw of posList) {
      if (typeof raw === 'string') {
        if (raw === 'Expr') {
          senseIsExpr = true;
        } else if (raw === 'Adverb' || raw === 'AdverbTo') {
          senseOtherTags.push({ coarse: '副词' });
        } else if (raw === 'Noun') {
          senseOtherTags.push({ coarse: '名词' });
        } else if (raw === 'Conjunction') {
          senseOtherTags.push({ coarse: '其他', detail: '接续词' });
        } else if (raw === 'Interjection') {
          senseOtherTags.push({ coarse: '其他', detail: '感叹词' });
        } else if (raw === 'Pronoun') {
          senseOtherTags.push({ coarse: '其他', detail: '代词' });
        } else if (raw === 'Particle') {
          senseOtherTags.push({ coarse: '其他', detail: '助词' });
        }
        continue;
      }

      if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>;
        if ('Verb' in obj) {
          sawVerb = true;
          const desc = flattenJotobaValue(obj.Verb);
          if (/Intransitive/i.test(desc)) isIntrans = true;
          if (/(^|[^n])Transitive/i.test(desc)) isTrans = true;
          if (/Godan/i.test(desc)) verbClass = '五段';
          else if (/Ichidan/i.test(desc)) verbClass = '一段';
          else if (/Suru/i.test(desc)) verbClass = 'サ変';
          else if (/Kuru/i.test(desc)) verbClass = 'カ変';
        }
        if ('Adjective' in obj) {
          const desc = flattenJotobaValue(obj.Adjective);
          if (/\bNa\b/i.test(desc)) senseOtherTags.push({ coarse: '形容词', detail: 'な形容词' });
          else if (/\bI\b|\bIi\b/i.test(desc)) senseOtherTags.push({ coarse: '形容词', detail: 'い形容词' });
          else if (/\bPreNoun\b/i.test(desc)) senseOtherTags.push({ coarse: '其他', detail: '连体词' });
        }
        if ('Noun' in obj) {
          senseOtherTags.push({ coarse: '名词' });
        }
        if ('Adverb' in obj) {
          senseOtherTags.push({ coarse: '副词' });
        }
      }
    }

    if (senseIsExpr) {
      tags.push({ coarse: '短语' });
    } else {
      tags.push(...senseOtherTags);
      if (sawVerb) {
        tags.push(buildJaVerbTag(verbClass, isIntrans, isTrans));
      }
    }
  }

  return mergePosLists(tags);
}

/**
 * Parse structured PosTag[] across ALL senses of a Jisho word entry.
 */
export function parseJishoPosTags(
  senses?: Array<{ parts_of_speech?: string[] }>,
  term?: string,
): PosTag[] {
  if (!Array.isArray(senses) || senses.length === 0) {
    return term && looksLikeJapanesePhrase(term) ? [{ coarse: '短语' }] : [];
  }

  const tags: PosTag[] = [];
  if (term && looksLikeJapanesePhrase(term)) {
    return [{ coarse: '短语' }];
  }

  for (const sense of senses) {
    const posList = sense.parts_of_speech ?? [];
    let senseIsExpr = false;
    let verbClass: '五段' | '一段' | 'サ変' | 'カ変' | null = null;
    let isTrans = false;
    let isIntrans = false;
    let sawVerb = false;
    const senseOtherTags: PosTag[] = [];

    for (const p of posList) {
      const lower = p.toLowerCase();
      if (lower.includes('expression')) {
        senseIsExpr = true;
      } else if (lower.includes('na-adjective')) {
        senseOtherTags.push({ coarse: '形容词', detail: 'な形容词' });
      } else if (lower.includes('i-adjective')) {
        senseOtherTags.push({ coarse: '形容词', detail: 'い形容词' });
      } else if (lower.includes('adverb')) {
        senseOtherTags.push({ coarse: '副词' });
      } else if (lower.includes('noun') && !lower.includes('pre-noun')) {
        senseOtherTags.push({ coarse: '名词' });
      } else if (lower.includes('verb')) {
        sawVerb = true;
        if (lower.includes('intransitive')) isIntrans = true;
        else if (lower.includes('transitive')) isTrans = true;
        if (lower.includes('godan')) verbClass = '五段';
        else if (lower.includes('ichidan')) verbClass = '一段';
        else if (lower.includes('suru')) verbClass = 'サ変';
        else if (lower.includes('kuru')) verbClass = 'カ変';
      } else if (lower.includes('conjunction')) {
        senseOtherTags.push({ coarse: '其他', detail: '接续词' });
      } else if (lower.includes('interjection')) {
        senseOtherTags.push({ coarse: '其他', detail: '感叹词' });
      }
    }

    if (senseIsExpr) {
      tags.push({ coarse: '短语' });
    } else {
      tags.push(...senseOtherTags);
      if (sawVerb) {
        tags.push(buildJaVerbTag(verbClass, isIntrans, isTrans));
      }
    }
  }

  return mergePosLists(tags);
}

/**
 * Parse Japanese POS strings from Youdao (`自五`, `他一`, `名・自サ`, `形動`, `形`, `副`, `慣用句`)
 * OR existing TriLex `JaMeta.pos` strings (`五段动词 / 自动词`, `名词 / サ变动词`, `ナ形容词`, `惯用表达`).
 */
export function parseJapanesePosString(rawStrings: string[], term?: string): PosTag[] {
  if (term && looksLikeJapanesePhrase(term)) {
    return [{ coarse: '短语' }];
  }

  const tags: PosTag[] = [];
  let sawExpr = false;

  for (const raw of rawStrings) {
    if (!raw || !raw.trim()) continue;
    // Check if the entire string is a combined Japanese verb description like "五段动词 / 自动词"
    const normalizedWhole = raw.trim();
    if (/惯用|慣用|短语|短語|連語|连语|成句|表达|表现|句型|词组|詞組/.test(normalizedWhole)) {
      sawExpr = true;
      tags.push({ coarse: '短语' });
      continue;
    }

    const parts = normalizedWhole
      .split(/[・·/／、,，;；|\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    let verbClass: '五段' | '一段' | 'サ変' | 'カ変' | null = null;
    let isIntrans = false;
    let isTrans = false;
    let sawVerb = false;

    for (const part of parts) {
      // Shorthand Youdao tokens like 自五, 他五, 自他五, 自一, 他一, 自サ, 他サ, 自他サ, カ変
      if (/^(?:自他|他自|自|他)?(?:五|上?一|下?一|サ|さ|カ|か)(?:変|变)?(?:动|動)?(?:词|詞)?$/.test(part)) {
        sawVerb = true;
        if (part.includes('自他') || part.includes('他自')) {
          isIntrans = true;
          isTrans = true;
        } else if (part.startsWith('自')) {
          isIntrans = true;
        } else if (part.startsWith('他')) {
          isTrans = true;
        }
        if (part.includes('五')) verbClass = '五段';
        else if (part.includes('一')) verbClass = '一段';
        else if (part.includes('サ') || part.includes('さ')) verbClass = 'サ変';
        else if (part.includes('カ') || part.includes('か')) verbClass = 'カ変';
        continue;
      }

      if (/五段/.test(part)) {
        sawVerb = true;
        verbClass = '五段';
        if (/自他/.test(part)) {
          isIntrans = true;
          isTrans = true;
        } else if (/自动|自動/.test(part)) isIntrans = true;
        else if (/他动|他動/.test(part)) isTrans = true;
        continue;
      }
      if (/一段/.test(part)) {
        sawVerb = true;
        verbClass = '一段';
        if (/自他/.test(part)) {
          isIntrans = true;
          isTrans = true;
        } else if (/自动|自動/.test(part)) isIntrans = true;
        else if (/他动|他動/.test(part)) isTrans = true;
        continue;
      }
      if (/サ変|サ变|さ変|さ变|suru/i.test(part)) {
        sawVerb = true;
        verbClass = 'サ変';
        if (/自他/.test(part)) {
          isIntrans = true;
          isTrans = true;
        } else if (/自动|自動/.test(part)) isIntrans = true;
        else if (/他动|他動/.test(part)) isTrans = true;
        continue;
      }
      if (/カ変|カ变|か変|か变|kuru/i.test(part)) {
        sawVerb = true;
        verbClass = 'カ変';
        if (/自他/.test(part)) {
          isIntrans = true;
          isTrans = true;
        } else if (/自动|自動/.test(part)) isIntrans = true;
        else if (/他动|他動/.test(part)) isTrans = true;
        continue;
      }
      if (/自他动|自他動|自他/.test(part)) {
        sawVerb = true;
        isIntrans = true;
        isTrans = true;
        continue;
      }
      if (/自动|自動|intransitive/i.test(part)) {
        sawVerb = true;
        isIntrans = true;
        continue;
      }
      if (/他动|他動|transitive/i.test(part)) {
        sawVerb = true;
        isTrans = true;
        continue;
      }
      if (/^动(?:词)?$|^動(?:詞)?$|^v\.?$/i.test(part)) {
        sawVerb = true;
        continue;
      }
      if (/形動|形动|ナ形|な形|形容动词|形容動詞|na-adj/i.test(part)) {
        tags.push({ coarse: '形容词', detail: 'な形容词' });
        continue;
      }
      if (/イ形|い形|^形(?:容词|容詞)?$|i-adj/i.test(part)) {
        tags.push({ coarse: '形容词', detail: 'い形容词' });
        continue;
      }
      if (/^名(?:词|詞)?$|^n\.?$/i.test(part)) {
        tags.push({ coarse: '名词' });
        continue;
      }
      if (/^副(?:词|詞)?$|^adv\.?$/i.test(part)) {
        tags.push({ coarse: '副词' });
        continue;
      }
      if (/接续|接続|接續/.test(part)) {
        tags.push({ coarse: '其他', detail: '接续词' });
        continue;
      }
      if (/感叹|感嘆|感動/.test(part)) {
        tags.push({ coarse: '其他', detail: '感叹词' });
        continue;
      }
      if (/连体|連体/.test(part)) {
        tags.push({ coarse: '其他', detail: '连体词' });
        continue;
      }
      if (/代(?:词|詞|名)/.test(part)) {
        tags.push({ coarse: '其他', detail: '代词' });
        continue;
      }
      if (/助(?:词|詞|動)/.test(part)) {
        tags.push({ coarse: '其他', detail: '助词' });
      }
    }

    if (sawVerb) {
      tags.push(buildJaVerbTag(verbClass, isIntrans, isTrans));
    }
  }

  if (sawExpr) return [{ coarse: '短语' }];
  return mergePosLists(tags);
}

// ================= English Dictionary POS Parsers =================

export interface WiktionaryPosEntryInput {
  partOfSpeech?: string;
  senses?: Array<{ tags?: string[]; definition?: string }>;
}

export interface CollinsPosEntryInput {
  pos?: string;
  pos_tips?: string;
}

/**
 * Parse structured PosTag[] for English from Youdao meanings, Collins pos_entry, WordNet ee, Wiktionary entries & tags.
 */
export function parseEnglishPosTags(input: {
  term?: string;
  zhMeanings?: string[];
  eeMeanings?: string[];
  extraPos?: string[];
  collinsPosEntries?: CollinsPosEntryInput[];
  wikiEntries?: WiktionaryPosEntryInput[];
}): PosTag[] {
  const tags: PosTag[] = [];
  const isPhrase = Boolean(input.term && looksLikeEnglishPhrase(input.term));
  if (isPhrase) {
    tags.push({ coarse: '短语' });
  }

  // 0. Parse Youdao Collins pos_entry (N-COUNT, N-UNCOUNT, N-VAR, V-T, V-I, V-T/V-I, PHRASE, etc.)
  for (const ce of input.collinsPosEntries ?? []) {
    const code = (ce.pos ?? '').toUpperCase().trim();
    const tips = (ce.pos_tips ?? '').trim();
    if (!code && !tips) continue;

    if (code === 'PHRASE' || code === 'PHRASAL VERB' || /短语|习语/.test(tips)) {
      if (isPhrase) {
        tags.push({ coarse: '短语' });
      }
    } else if (code === 'N-COUNT' || code === 'N-SING' || code === 'N-PLURAL' || tips.includes('可数名词') && !tips.includes('不可数')) {
      tags.push({ coarse: '名词', detail: '可数名词' });
    } else if (code === 'N-UNCOUNT' || code === 'N-MASS' || tips.includes('不可数名词')) {
      tags.push({ coarse: '名词', detail: '不可数名词' });
    } else if (code === 'N-VAR') {
      tags.push({ coarse: '名词', detail: '可数/不可数' });
    } else if (code.startsWith('N-')) {
      tags.push({ coarse: '名词' });
    } else if (code === 'V-T/V-I' || code === 'V-I/V-T' || code === 'V-ERG') {
      tags.push({ coarse: '动词', detail: '及物/不及物' });
    } else if (code === 'V-T' || (tips.includes('及物动词') && !tips.includes('不及物'))) {
      tags.push({ coarse: '动词', detail: '及物动词' });
    } else if (code === 'V-I' || tips.includes('不及物动词')) {
      tags.push({ coarse: '动词', detail: '不及物动词' });
    } else if (code === 'VERB' || code.startsWith('V-')) {
      tags.push({ coarse: '动词' });
    } else if (code === 'ADJ' || code === 'ADJ-GRADED') {
      tags.push({ coarse: '形容词' });
    } else if (code === 'ADV') {
      tags.push({ coarse: '副词' });
    } else if (code === 'PREP') {
      tags.push({ coarse: '其他', detail: '介词' });
    } else if (code === 'CONJ') {
      tags.push({ coarse: '其他', detail: '连词' });
    } else if (code === 'PRON') {
      tags.push({ coarse: '其他', detail: '代词' });
    }
  }

  // 1. Parse Wiktionary entries (carries accurate countable/uncountable & transitive/intransitive tags!)
  for (const entry of input.wikiEntries ?? []) {
    const pos = entry.partOfSpeech?.toLowerCase().trim() ?? '';
    if (!pos) continue;
    const allSenseTags = new Set<string>();
    for (const s of entry.senses ?? []) {
      for (const t of s.tags ?? []) {
        allSenseTags.add(t.toLowerCase());
      }
    }

    if (pos === 'noun' || pos === 'proper noun') {
      const countable = allSenseTags.has('countable');
      const uncountable = allSenseTags.has('uncountable');
      if (countable && uncountable) {
        tags.push({ coarse: '名词', detail: '可数/不可数' });
      } else if (countable) {
        tags.push({ coarse: '名词', detail: '可数名词' });
      } else if (uncountable) {
        tags.push({ coarse: '名词', detail: '不可数名词' });
      } else {
        tags.push({ coarse: '名词' });
      }
    } else if (pos === 'verb') {
      const trans = allSenseTags.has('transitive');
      const intrans = allSenseTags.has('intransitive');
      if (trans && intrans) {
        tags.push({ coarse: '动词', detail: '及物/不及物' });
      } else if (trans) {
        tags.push({ coarse: '动词', detail: '及物动词' });
      } else if (intrans) {
        tags.push({ coarse: '动词', detail: '不及物动词' });
      } else {
        tags.push({ coarse: '动词' });
      }
    } else if (pos === 'adjective') {
      tags.push({ coarse: '形容词' });
    } else if (pos === 'adverb') {
      tags.push({ coarse: '副词' });
    } else if (pos === 'phrase' || pos === 'idiom' || pos === 'proverb') {
      tags.push({ coarse: '短语' });
    } else if (pos === 'preposition') {
      tags.push({ coarse: '其他', detail: '介词' });
    } else if (pos === 'conjunction') {
      tags.push({ coarse: '其他', detail: '连词' });
    } else if (pos === 'pronoun') {
      tags.push({ coarse: '其他', detail: '代词' });
    } else if (pos === 'interjection') {
      tags.push({ coarse: '其他', detail: '感叹词' });
    } else if (pos === 'determiner' || pos === 'article') {
      tags.push({ coarse: '其他', detail: '限定词' });
    }
  }

  // 2. Parse Youdao / Oxford / Chinese meaning POS markers (e.g. "n. 记录；vt. 录制；vi. 录音", "[C]", "[U]")
  const textPool = [
    ...(input.zhMeanings ?? []),
    ...(input.eeMeanings ?? []),
    ...(input.extraPos ?? []),
  ];
  for (const raw of textPool) {
    if (!raw) continue;
    const chunks = raw.split(/[;；\n]+/);
    for (const chunk of chunks) {
      const s = chunk.trim();
      if (!s) continue;

      // Compound vt.& vi. / vi.& vt.
      if (/\b(?:vt\.?\s*[&/＆]\s*vi\.?|vi\.?\s*[&/＆]\s*vt\.?)/i.test(s)) {
        tags.push({ coarse: '动词', detail: '及物/不及物' });
      } else {
        if (/(?:^|[\s(（/])vt\./i.test(s) || /^vt\b/i.test(s)) {
          tags.push({ coarse: '动词', detail: '及物动词' });
        }
        if (/(?:^|[\s(（/])vi\./i.test(s) || /^vi\b/i.test(s)) {
          tags.push({ coarse: '动词', detail: '不及物动词' });
        }
        if (/(?:^|[\s(（/])v\./i.test(s) || /^verb\b/i.test(s)) {
          tags.push({ coarse: '动词' });
        }
      }

      if (/(?:^|[\s(（/])n\./i.test(s) || /^noun\b/i.test(s)) {
        const hasC = /\[C\]|\[C,\s*U\]|可数/.test(s);
        const hasU = /\[U\]|\[C,\s*U\]|不可数/.test(s);
        if (hasC && hasU) tags.push({ coarse: '名词', detail: '可数/不可数' });
        else if (hasU) tags.push({ coarse: '名词', detail: '不可数名词' });
        else if (hasC) tags.push({ coarse: '名词', detail: '可数名词' });
        else tags.push({ coarse: '名词' });
      }

      if (/(?:^|[\s(（/])(?:adj|a)\./i.test(s) || /^adjective\b/i.test(s)) {
        tags.push({ coarse: '形容词' });
      }
      if (/(?:^|[\s(（/])(?:adv|ad)\./i.test(s) || /^adverb\b/i.test(s)) {
        tags.push({ coarse: '副词' });
      }
      if (/(?:^|[\s(（/])(?:phr|idiom)\./i.test(s) || /短语|习惯用语|习语/.test(s)) {
        tags.push({ coarse: '短语' });
      }
      if (/(?:^|[\s(（/])prep\./i.test(s)) {
        tags.push({ coarse: '其他', detail: '介词' });
      }
      if (/(?:^|[\s(（/])conj\./i.test(s)) {
        tags.push({ coarse: '其他', detail: '连词' });
      }
      if (/(?:^|[\s(（/])pron\./i.test(s)) {
        tags.push({ coarse: '其他', detail: '代词' });
      }
      if (/(?:^|[\s(（/])(?:int|interj)\./i.test(s)) {
        tags.push({ coarse: '其他', detail: '感叹词' });
      }
    }
  }

  // Multi-word English idioms like "take for granted" should remain cleanly 短语 if phrase was detected
  if (isPhrase) {
    return [{ coarse: '短语' }];
  }

  return mergePosLists(tags);
}

// ================= Korean Dictionary POS Parsers =================

/**
 * Parse structured PosTag[] for Korean.
 * Korean verbs & adjectives are marked with detail "活用词" to explicitly distinguish
 * Korean inflectable adjectives from Japanese な形容词.
 */
export function parseKoreanPosTags(input: {
  term?: string;
  rawPosStrings?: string[];
  wikiEntries?: Array<{ partOfSpeech?: string }>;
}): PosTag[] {
  if (input.term && looksLikeKoreanPhrase(input.term)) {
    return [{ coarse: '短语' }];
  }

  const tags: PosTag[] = [];

  for (const entry of input.wikiEntries ?? []) {
    const pos = entry.partOfSpeech?.toLowerCase().trim() ?? '';
    if (pos === 'verb') tags.push({ coarse: '动词', detail: '活用词' });
    else if (pos === 'adjective') tags.push({ coarse: '形容词', detail: '活用词' });
    else if (pos === 'noun' || pos === 'proper noun') tags.push({ coarse: '名词' });
    else if (pos === 'adverb') tags.push({ coarse: '副词' });
    else if (pos === 'phrase' || pos === 'idiom' || pos === 'proverb') tags.push({ coarse: '短语' });
    else if (pos === 'particle') tags.push({ coarse: '其他', detail: '助词' });
    else if (pos === 'interjection') tags.push({ coarse: '其他', detail: '感叹词' });
    else if (pos === 'pronoun') tags.push({ coarse: '其他', detail: '代词' });
    else if (pos === 'determiner') tags.push({ coarse: '其他', detail: '冠词' });
  }

  for (const raw of input.rawPosStrings ?? []) {
    if (!raw || !raw.trim()) continue;
    const parts = raw
      .split(/[・·/／、,，;；|\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const part of parts) {
      if (part === '품사 없음' || /短语|惯用|관용|속담|表达|表现/.test(part)) {
        tags.push({ coarse: '短语' });
      } else if (
        part === '동사' ||
        part === '보조동사' ||
        /^(?:他|自|补助)?动(?:词)?$|^verb$/i.test(part)
      ) {
        tags.push({ coarse: '动词', detail: '活用词' });
      } else if (
        part === '형용사' ||
        part === '보조형용사' ||
        /^(?:补助)?形(?:容词)?$|^adjective$|^adj\.?$/i.test(part)
      ) {
        tags.push({ coarse: '形容词', detail: '活用词' });
      } else if (part === '의존명사' || part === '依存名词') {
        tags.push({ coarse: '名词', detail: '依存名词' });
      } else if (part === '명사' || /^名(?:词)?$|^noun$|^n\.?$/i.test(part)) {
        tags.push({ coarse: '名词' });
      } else if (part === '부사' || /^副(?:词)?$|^adverb$|^adv\.?$/i.test(part)) {
        tags.push({ coarse: '副词' });
      } else if (part === '조사' || part === '助词') {
        tags.push({ coarse: '其他', detail: '助词' });
      } else if (part === '관형사' || part === '冠词') {
        tags.push({ coarse: '其他', detail: '冠词' });
      } else if (part === '대명사' || part === '代词') {
        tags.push({ coarse: '其他', detail: '代词' });
      } else if (part === '수사' || part === '数词') {
        tags.push({ coarse: '其他', detail: '数词' });
      } else if (part === '감탄사' || part === '感叹词') {
        tags.push({ coarse: '其他', detail: '感叹词' });
      }
    }
  }

  return mergePosLists(tags);
}

// ================= Existing Vocab Deterministic Inference / Backfill =================

/**
 * Deterministically infer structured two-level POS for an existing VocabItem
 * using its existing metadata (`meta.pos`), `meaning` POS annotations, `tags`,
 * and safe language-specific morphology/phrase rules.
 *
 * Always returns at least one tag, falling back to `[{ coarse: '其他' }]`
 * when genuinely uninferrable (ready for manual editing or background dictionary refinement).
 */
export function inferPosForVocabItem(
  item: Pick<VocabItem, 'lang' | 'term' | 'meaning' | 'meta' | 'tags'>,
): PosTag[] {
  const term = item.term.trim();
  const meaning = item.meaning?.trim() ?? '';
  const tags = item.tags ?? [];

  // Check explicit user/dictionary tags first for phrase hints (avoid matching generic study tag "表达")
  const hasPhraseTag = tags.some((t) =>
    /短语|惯用|习语|成语|句型|词组|詞組|phrase|idiom/i.test(t),
  );

  if (item.lang === 'ja') {
    const m = (item.meta ?? {}) as JaMeta;
    if (hasPhraseTag || looksLikeJapanesePhrase(term)) {
      return [{ coarse: '短语' }];
    }

    const fromMeta = m.pos ? parseJapanesePosString([m.pos], term) : [];
    if (fromMeta.length > 0) return fromMeta;

    // Inspect explicit bracketed/prefixed POS markers in meaning (e.g. 【自五】/ [形動] / （名・自サ）)
    const jaPrefixMatches = Array.from(
      meaning.matchAll(/(?:【([^】]{1,12})】|\[([^\]]{1,12})\]|(?:^|[;；\n])\s*(自他?[五一サカ]|他[五一サカ]|自[五一サカ]|形[動动]|名・[自他]?サ|名|副)(?:[\s.。、:：]|$))/g),
    )
      .map((match) => match[1] || match[2] || match[3])
      .filter(Boolean);
    if (jaPrefixMatches.length > 0) {
      const fromMeaning = parseJapanesePosString(jaPrefixMatches, term);
      if (fromMeaning.length > 0) return fromMeaning;
    }

    // Safe Japanese morphological fallback when meta.pos is missing
    if (/(?:やか|らか|的)$/.test(term) && /的(?:$|，|,|；|;|、|\s)/.test(meaning)) {
      return [{ coarse: '形容词', detail: 'な形容词' }];
    }
    if (/する$/.test(term) && term.length >= 3) {
      return [{ coarse: '动词', detail: 'サ変' }];
    }
    if (/^[ァ-ヶー・]+$/.test(term) && term.length >= 2) {
      // Pure katakana loanwords are overwhelmingly nouns unless meaning says "的"
      if (!/的(?:$|，|,|；|;)/.test(meaning)) {
        return [{ coarse: '名词' }];
      }
    }
    if (tags.some((t) => /动词/.test(t))) {
      return [{ coarse: '动词' }];
    }
    if (tags.some((t) => /形容词/.test(t))) {
      return [{ coarse: '形容词' }];
    }
    if (tags.some((t) => /副词/.test(t))) {
      return [{ coarse: '副词' }];
    }
    return [{ coarse: '其他' }];
  }

  if (item.lang === 'en') {
    if (hasPhraseTag || looksLikeEnglishPhrase(term)) {
      return [{ coarse: '短语' }];
    }

    const fromMeaning = parseEnglishPosTags({
      term,
      zhMeanings: [meaning],
    });
    if (fromMeaning.length > 0) return fromMeaning;

    // Safe suffix/meaning clues when meaning has no explicit n./v./adj. prefix
    const lower = term.toLowerCase();
    if (/^[a-z-]+$/.test(lower)) {
      if (lower.endsWith('ly') && lower.length >= 5 && /地(?:$|，|,|；|;)/.test(meaning)) {
        return [{ coarse: '副词' }];
      }
      if (
        /(?:tion|sion|ment|ness|ity|ance|ence|ship|ism|ist)$/.test(lower) &&
        !/的(?:$|，|,|；|;)/.test(meaning)
      ) {
        return [{ coarse: '名词' }];
      }
      if (/(?:ful|less|ous|ive|able|ible|al|ic)$/.test(lower) && /的(?:$|，|,|；|;|（|\()/.test(meaning)) {
        return [{ coarse: '形容词' }];
      }
      if (/(?:ize|ise|ify|ate)$/.test(lower) && !/的(?:$|，|,|；|;)/.test(meaning)) {
        return [{ coarse: '动词' }];
      }
    }

    return [{ coarse: '其他' }];
  }

  // Korean
  const m = (item.meta ?? {}) as KoMeta;
  if (hasPhraseTag || looksLikeKoreanPhrase(term)) {
    return [{ coarse: '短语' }];
  }

  const fromMeta = m.pos ? parseKoreanPosTags({ term, rawPosStrings: [m.pos] }) : [];
  if (fromMeta.length > 0) return fromMeta;

  const koPrefixMatches = Array.from(
    meaning.matchAll(/(?:【([^】]{1,10})】|\[([^\]]{1,10})\]|(?:^|[;；\n])\s*(n\.|v\.|adj\.|adv\.|명사|동사|형용사|부사)(?:[\s.。、:：]|$))/gi),
  )
    .map((match) => match[1] || match[2] || match[3])
    .filter(Boolean);
  if (koPrefixMatches.length > 0) {
    const fromMeaning = parseKoreanPosTags({ term, rawPosStrings: koPrefixMatches });
    if (fromMeaning.length > 0) return fromMeaning;
  }

  const base = (m.baseForm || term).trim();
  if (/(?:스럽다|롭다|답다|적이다)$/.test(base)) {
    return [{ coarse: '形容词', detail: '活用词' }];
  }
  if (/(?:하다|되다|시키다)$/.test(base) && base.length >= 3) {
    if (/的(?:$|，|,|；|;|（|\()/.test(meaning) && !/做|进行|使|变/.test(meaning)) {
      return [{ coarse: '形容词', detail: '活用词' }];
    }
    return [{ coarse: '动词', detail: '活用词' }];
  }
  if (base.endsWith('다') && base.length >= 2) {
    if (/的(?:$|，|,|；|;|（|\()/.test(meaning)) {
      return [{ coarse: '形容词', detail: '活用词' }];
    }
    return [{ coarse: '动词', detail: '活用词' }];
  }

  return [{ coarse: '其他' }];
}

export function getEffectivePosTags(item: VocabItem): PosTag[] {
  if (item.pos && item.pos.length > 0) {
    return item.pos;
  }
  return inferPosForVocabItem(item);
}

export function matchesCoarsePos(item: VocabItem, filter: PosCoarse): boolean {
  return getEffectivePosTags(item).some((t) => t.coarse === filter);
}
