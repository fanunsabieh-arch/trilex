import { dateChrono, defineScheduler, Rating, State } from 'ts-fsrs';
import type { Grade } from 'ts-fsrs';
import {
  schedulerDesiredRetentionMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware,
} from 'ts-fsrs/middlewares';
import { FSRS6_DEFAULT_WEIGHTS, FSRS6Model } from 'ts-fsrs/models/fsrs-6';
import type { FsrsRating, VocabItem } from '../types/vocab';

const fsrs6Definition = defineScheduler({
  model: FSRS6Model,
  chrono: dateChrono,
})
  .use(schedulerDesiredRetentionMiddleware)
  .use(schedulerStatsMiddleware)
  .use(schedulerScheduledDaysMiddleware)
  .use(schedulerLearningStepsMiddleware)
  .use(schedulerMaximumIntervalMiddleware)
  .use(schedulerMonotonicIntervalMiddleware);

const schedulerCache = new Map<number, ReturnType<typeof fsrs6Definition.create>>();

function getScheduler(desiredRetention: number = 0.9) {
  const clamped = Math.round(Math.max(0.75, Math.min(0.97, desiredRetention)) * 100) / 100;
  let instance = schedulerCache.get(clamped);
  if (!instance) {
    instance = fsrs6Definition.create({
      config: {
        weights: [...FSRS6_DEFAULT_WEIGHTS],
        enableShortTerm: true,
        numRelearningSteps: 1,
        desiredRetention: clamped,
        learningSteps: ['1m', '10m'],
        relearningSteps: ['10m'],
        maximumInterval: 36500,
        fractionalDays: false,
      },
    });
    schedulerCache.set(clamped, instance);
  }
  return instance;
}

type SchedulerCard = ReturnType<ReturnType<typeof fsrs6Definition.create>['newCard']>;

function stateToScheduleStatus(state: number): SchedulerCard['scheduleStatus'] {
  switch (state) {
    case State.Learning:
    case State.Relearning:
      return 'learning';
    case State.Review:
      return 'review';
    default:
      return 'new';
  }
}

function vocabFsrsToSchedulerCard(fsrs: VocabItem['fsrs']): SchedulerCard {
  const stateNum = fsrs.state === 1 || fsrs.state === 2 || fsrs.state === 3 ? fsrs.state : State.New;
  const dueAt = new Date(fsrs.due);
  const lastReviewAt = fsrs.last_review ? new Date(fsrs.last_review) : null;

  // Infer current learning step from stored timestamps while preserving strict schema
  let learningStep = 0;
  if (stateNum === State.Learning && lastReviewAt) {
    const stepMs = fsrs.due - fsrs.last_review!;
    if (stepMs >= 8 * 60 * 1000) {
      learningStep = 1;
    }
  }

  return {
    stability: fsrs.stability,
    difficulty: fsrs.difficulty,
    state: stateNum,
    scheduleStatus: stateToScheduleStatus(stateNum),
    dueAt,
    lastReviewAt,
    reps: fsrs.reps,
    lapses: fsrs.lapses,
    scheduledDays: fsrs.scheduled_days,
    learningStep,
  };
}

function schedulerCardToVocabFsrs(
  card: SchedulerCard,
  previousLastReview: number | undefined,
  nowMs: number,
): VocabItem['fsrs'] {
  const elapsedDays =
    previousLastReview !== undefined
      ? Math.max(0, Math.floor((nowMs - previousLastReview) / 86_400_000))
      : 0;

  return {
    due: card.dueAt.getTime(),
    stability: Number(card.stability.toFixed(4)),
    difficulty: Number(card.difficulty.toFixed(4)),
    elapsed_days: elapsedDays,
    scheduled_days: card.scheduledDays,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    last_review: card.lastReviewAt ? card.lastReviewAt.getTime() : undefined,
  };
}

export function createInitialFsrs(nowMs: number = Date.now()): VocabItem['fsrs'] {
  const scheduler = getScheduler(0.9);
  const card = scheduler.newCard({ now: new Date(nowMs) });
  return {
    due: card.dueAt.getTime(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 0,
    lapses: 0,
    state: card.state,
    last_review: undefined,
  };
}

export function formatIntervalText(dueMs: number, nowMs: number, scheduledDays: number): string {
  const diffMs = Math.max(0, dueMs - nowMs);
  const mins = Math.round(diffMs / 60_000);
  if (scheduledDays === 0) {
    if (mins <= 1) return '1分钟';
    if (mins < 60) return `${mins}分钟`;
    const hrs = Math.round(mins / 60);
    return `${hrs}小时`;
  }
  if (scheduledDays < 30) {
    return `${scheduledDays}天`;
  }
  if (scheduledDays < 365) {
    const months = (scheduledDays / 30).toFixed(1).replace(/\.0$/, '');
    return `${months}个月`;
  }
  const years = (scheduledDays / 365).toFixed(1).replace(/\.0$/, '');
  return `${years}年`;
}

export interface RatingPreview {
  rating: FsrsRating;
  label: string;
  shortHint: string;
  intervalText: string;
  nextFsrs: VocabItem['fsrs'];
}

const RATING_META: Record<FsrsRating, { label: string; shortHint: string; grade: Grade }> = {
  1: { label: '重来', shortHint: '忘了', grade: Rating.Again },
  2: { label: '困难', shortHint: '吃力', grade: Rating.Hard },
  3: { label: '良好', shortHint: '记起', grade: Rating.Good },
  4: { label: '简单', shortHint: '秒答', grade: Rating.Easy },
};

export function previewFsrsRatings(
  item: VocabItem,
  nowMs: number = Date.now(),
  desiredRetention: number = 0.9,
): RatingPreview[] {
  const scheduler = getScheduler(desiredRetention);
  const card = vocabFsrsToSchedulerCard(item.fsrs);
  const nowDate = new Date(nowMs);
  const map = new Map<FsrsRating, RatingPreview>();

  for (const previewItem of scheduler.preview({ card, now: nowDate })) {
    const rating = previewItem.grade as FsrsRating;
    if (!RATING_META[rating]) continue;
    const nextFsrs = schedulerCardToVocabFsrs(previewItem.card, item.fsrs.last_review, nowMs);
    map.set(rating, {
      rating,
      label: RATING_META[rating].label,
      shortHint: RATING_META[rating].shortHint,
      intervalText: formatIntervalText(nextFsrs.due, nowMs, nextFsrs.scheduled_days),
      nextFsrs,
    });
  }

  return ([1, 2, 3, 4] as FsrsRating[])
    .map((r) => map.get(r))
    .filter((v): v is RatingPreview => Boolean(v));
}

export function applyFsrsReview(
  item: VocabItem,
  rating: FsrsRating,
  nowMs: number = Date.now(),
  desiredRetention: number = 0.9,
): VocabItem['fsrs'] {
  const scheduler = getScheduler(desiredRetention);
  const card = vocabFsrsToSchedulerCard(item.fsrs);
  const grade = RATING_META[rating].grade;
  const result = scheduler.review({ card, grade, now: new Date(nowMs) });
  return schedulerCardToVocabFsrs(result.card, item.fsrs.last_review, nowMs);
}

export function getRetrievability(item: VocabItem, nowMs: number = Date.now()): number | null {
  if (item.fsrs.state === State.New || !item.fsrs.last_review || item.fsrs.stability <= 0) {
    return null;
  }
  const scheduler = getScheduler(0.9);
  const elapsedDays = Math.max(0, (nowMs - item.fsrs.last_review) / 86_400_000);
  const r = scheduler.model.forgettingCurve(
    { stability: item.fsrs.stability, difficulty: item.fsrs.difficulty },
    elapsedDays,
  );
  return Math.max(0, Math.min(1, r));
}

export function isCardDue(item: VocabItem, nowMs: number = Date.now()): boolean {
  return item.status === 'active' && item.fsrs.due <= nowMs;
}

export function getFsrsStateLabel(state: number): string {
  switch (state) {
    case State.New:
      return '新词';
    case State.Learning:
      return '学习中';
    case State.Review:
      return '复习中';
    case State.Relearning:
      return '重学中';
    default:
      return '新词';
  }
}

export function formatDueRelative(dueMs: number, nowMs: number = Date.now()): string {
  const diff = dueMs - nowMs;
  if (diff <= 0) {
    const overdueHrs = Math.floor(Math.abs(diff) / 3_600_000);
    if (overdueHrs < 1) return '现在到期';
    if (overdueHrs < 24) return `已到期 ${overdueHrs} 小时`;
    return `已到期 ${Math.floor(overdueHrs / 24)} 天`;
  }
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `${Math.max(1, mins)} 分钟后`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} 小时后`;
  const days = Math.round(hrs / 24);
  return `${days} 天后`;
}
