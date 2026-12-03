import type { TranslationKey } from '../i18n/translations';
import type { BadgeKey } from '../services/analyticsService';

export const ALL_BADGE_KEYS: readonly BadgeKey[] = [
  'first_step',
  'punctual_streak',
  'homework_hero',
  'exam_challenger',
  'honor_roll',
  'star_bonus',
  'centurion',
];

export const BADGE_LABEL_KEY: Record<BadgeKey, TranslationKey> = {
  first_step: 'badgeFirstStep',
  punctual_streak: 'badgePunctualStreak',
  homework_hero: 'badgeHomeworkHero',
  exam_challenger: 'badgeExamChallenger',
  honor_roll: 'badgeHonorRoll',
  star_bonus: 'badgeStarBonus',
  centurion: 'badgeCenturion',
};
