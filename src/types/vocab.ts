export type Lang = 'ja' | 'en' | 'ko';
export type WordStatus = 'inbox' | 'active' | 'archived';

export const POS_COARSE_LIST = ['名词', '动词', '形容词', '副词', '短语', '其他'] as const;
export type PosCoarse = (typeof POS_COARSE_LIST)[number];

export interface PosTag {
  coarse: PosCoarse;
  detail?: string;
}

export interface ContextEntry {
  id: string;
  sentence: string;      // 原句，支持手动用 {{词}} 标记挖空位置，未标记时自动匹配原词/词干
  translation?: string;  // 可选句意备注
  source?: string;       // 来源（如视频/文章名）
  addedAt: number;
}

export interface JaMeta {
  kanji?: string;        // 汉字写法（纯假名词可空）
  reading: string;       // 假名读音（与汉字独立存储）
  pitchAccent?: string;  // 声调核，如 "0", "1", "2" 或 "⓪"
  pos?: string;          // 词性/动词分类（五段/一段/サ变/自他动词）
  pairedVerb?: string;   // 对应的自/他动词
}

export interface EnMeta {
  phonetic?: string;     // 音标
  collocations: string[];// 核心搭配/短语
  register?: 'casual' | 'formal' | 'slang' | 'written' | 'neutral';
  nuance?: string;       // 词根/近义词辨析/使用语境
}

export interface KoMeta {
  baseForm?: string;            // 词干原形（如 -다）
  actualPronunciation?: string; // 实际连音/变音读法（与拼写分离）
  hanja?: string;               // 对应汉字词（如 약束 -> 約束）
  pos?: string;
}

export interface VocabItem {
  id: string;
  lang: Lang;
  term: string;                 // 主词条展示文本
  meaning: string;              // 核心释义
  status: WordStatus;           // 收件箱 / 正式库 / 已斩词归档
  encounterCount: number;       // 遭遇次数（重复录入时自动 +1）
  contexts: ContextEntry[];     // 语境例句列表
  linkedIds: string[];          // 跨语种双向关联的词条 ID（同源汉字词/外来语）
  tags: string[];
  /** Two-level structured part-of-speech tags across JA/EN/KO (supports multiple POS per word) */
  pos?: PosTag[];
  meta: JaMeta | EnMeta | KoMeta;
  fsrs: {
    due: number;
    stability: number;
    difficulty: number;
    elapsed_days: number;
    scheduled_days: number;
    reps: number;
    lapses: number;
    state: number;
    last_review?: number;
  };
  createdAt: number;
  updatedAt: number;
  /** Marked true by external API minimal inserts (e.g. Muse) until dictionary/AI enrichment completes */
  needs_completion?: boolean;
  /** Supabase public.words.id (UUID) populated during cloud sync for relational joins (e.g. excerpt_words) */
  cloudId?: string;
}

export interface GrammarNote {
  id: string;
  point: string;
  explanation: string;
}

export interface ExcerptItem {
  id: string;                 // UUID v4 matching Supabase public.excerpts.id
  lang: Lang;
  title?: string;
  originalText: string;
  translation?: string;
  source?: string;
  note?: string;
  tags: string[];
  grammarNotes: GrammarNote[];
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ExcerptWordLink {
  key: string;                // `${excerptId}::${wordId}`
  excerptId: string;
  wordId: string;             // Local VocabItem.id
  createdAt: number;
}

export type FsrsRating = 1 | 2 | 3 | 4;

export interface ReviewLogEntry {
  id?: number;
  vocabId: string;
  lang: Lang;
  rating: FsrsRating;
  reviewedAt: number;
  dayKey: string; // YYYY-MM-DD local date
}

export interface AppSettings {
  theme: 'dark' | 'light';
  speechRate: number;            // 0.65 - 1.25
  autoSpeakOnReveal: boolean;    // Reveal answer tap triggers TTS synchronously on iOS
  reviewClozeFirst: boolean;     // Prefer cloze context sentence on card front when available
  desiredRetention: number;      // FSRS desired retention (0.8 - 0.95)
  defaultCaptureStatus: 'inbox' | 'active';
  dismissedIosPwaTip: boolean;
  // Dictionary & BYOK AI optional settings (stored locally in IndexedDB)
  krdictApiKey?: string;
  aiBaseUrl?: string;
  aiApiKey?: string;
  aiModel?: string;
  dictProxyBaseUrl?: string;
  // Backup tracking for gentle periodic backup visual reminder
  lastBackupAt?: number;
  lastBackupVocabCount?: number;
  // Optional Supabase cloud sync overrides (only anon/publishable key, never service_role)
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'dark',
  speechRate: 0.95,
  autoSpeakOnReveal: false,
  reviewClozeFirst: true,
  desiredRetention: 0.9,
  defaultCaptureStatus: 'inbox',
  dismissedIosPwaTip: false,
  krdictApiKey: '',
  aiBaseUrl: 'https://api.openai.com/v1',
  aiApiKey: '',
  aiModel: 'gpt-4o-mini',
  dictProxyBaseUrl: '',
};

export function isJaMeta(lang: Lang, meta: VocabItem['meta']): meta is JaMeta {
  return lang === 'ja' && meta !== null && typeof meta === 'object';
}

export function isEnMeta(lang: Lang, meta: VocabItem['meta']): meta is EnMeta {
  return lang === 'en' && meta !== null && typeof meta === 'object';
}

export function isKoMeta(lang: Lang, meta: VocabItem['meta']): meta is KoMeta {
  return lang === 'ko' && meta !== null && typeof meta === 'object';
}

export function createEmptyMeta(lang: Lang): JaMeta | EnMeta | KoMeta {
  if (lang === 'ja') {
    return { reading: '', kanji: '', pitchAccent: '', pos: '', pairedVerb: '' };
  }
  if (lang === 'en') {
    return { phonetic: '', collocations: [], register: 'neutral', nuance: '' };
  }
  return { baseForm: '', actualPronunciation: '', hanja: '', pos: '' };
}
