import type { EnMeta, JaMeta, KoMeta, Lang } from '../../types/vocab';

export interface LookupExample {
  sentence: string;
  translation?: string;
  source?: string;
}

export interface LookupResult {
  id: string;
  lang: Lang;
  term: string;
  meaning: string;
  secondaryMeanings?: string[];
  audioUrls: string[];
  examples: LookupExample[];
  sources: string[];
  common?: boolean;
  badges?: string[];
  meta: JaMeta | EnMeta | KoMeta;
  isAi?: boolean;
}

export interface SourceStatus {
  name: string;
  ok: boolean;
  error?: string;
}

export interface LookupResponse {
  query: string;
  lang: Lang;
  results: LookupResult[];
  sourceStatuses: SourceStatus[];
  fromCache: boolean;
  fetchedAt: number;
}

export interface LookupOptions {
  krdictApiKey?: string;
  dictProxyBaseUrl?: string;
  bypassCache?: boolean;
}

export interface ExternalDictLink {
  label: string;
  url: string;
}

export function getExternalDictLinks(lang: Lang, query: string): ExternalDictLink[] {
  const q = encodeURIComponent(query.trim());
  if (lang === 'en') {
    return [
      {
        label: '剑桥词典',
        url: `https://dictionary.cambridge.org/dictionary/english-chinese-simplified/${q}`,
      },
      {
        label: 'YouGlish 语境',
        url: `https://youglish.com/pronounce/${q}/english`,
      },
    ];
  }
  if (lang === 'ja') {
    return [
      { label: 'Jotoba', url: `https://jotoba.de/search/0/${q}` },
      { label: 'Weblio 辞书', url: `https://www.weblio.jp/content/${q}` },
      { label: 'Jisho', url: `https://jisho.org/search/${q}` },
    ];
  }
  return [
    {
      label: 'Naver 中韩词典',
      url: `https://zh.dict.naver.com/#/search?query=${q}`,
    },
    {
      label: '国立国语院',
      url: `https://krdict.korean.go.kr/chn/dicSearch/search?nation=chn&nationCode=11&mainSearchWord=${q}`,
    },
  ];
}
