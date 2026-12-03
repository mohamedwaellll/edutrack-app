import React, { useCallback, useEffect, useState } from 'react';
import { Award, Flame, Lock, Medal, RefreshCw, Sparkles, Trophy } from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import {
  analyticsService,
  type MaskedStudentLeaderboardEntry,
  type StudentGamificationBreakdown,
} from '../services/analyticsService';
import { formatCairoDateTime } from '../services/portalPayloadValidation';
import { ALL_BADGE_KEYS, BADGE_LABEL_KEY } from './gamificationBadgeMeta';

interface StudentGamificationPanelProps {
  mode: 'student' | 'parent';
  studentId?: string | null;
  refreshKey?: number;
}

export const StudentGamificationPanel: React.FC<StudentGamificationPanelProps> = ({
  mode,
  studentId = null,
  refreshKey = 0,
}) => {
  const { t } = usePreferences();
  const [loading, setLoading] = useState(Boolean(mode === 'student' || studentId));
  const [error, setError] = useState<string | null>(null);
  const [gamification, setGamification] = useState<StudentGamificationBreakdown | null>(null);
  const [myRank, setMyRank] = useState<number | null>(null);
  const [leaderboard, setLeaderboard] = useState<MaskedStudentLeaderboardEntry[]>([]);

  const reload = useCallback(async () => {
    if (mode === 'parent' && !studentId) return;
    setLoading(true);
    setError(null);

    if (mode === 'student') {
      const res = await analyticsService.getStudentGamificationProfile();
      setLoading(false);
      if (res.error || !res.data) {
        setError(res.error || 'Unable to load progress.');
        return;
      }
      setGamification(res.data.gamification);
      setMyRank(res.data.my_rank);
      setLeaderboard(res.data.group_leaderboard);
    } else if (studentId) {
      const res = await analyticsService.getParentChildGamification(studentId);
      setLoading(false);
      if (res.error || !res.data) {
        setError(res.error || 'Unable to load progress.');
        return;
      }
      setGamification(res.data.gamification);
      setMyRank(null);
      setLeaderboard([]);
    }
  }, [mode, studentId]);

  useEffect(() => {
    if (mode === 'parent' && !studentId) return;

    let active = true;
    if (mode === 'student') {
      analyticsService
        .getStudentGamificationProfile()
        .then((res) => {
          if (!active) return;
          setLoading(false);
          if (res.error || !res.data) {
            setError(res.error || null);
            return;
          }
          setError(null);
          setGamification(res.data.gamification);
          setMyRank(res.data.my_rank);
          setLeaderboard(res.data.group_leaderboard);
        })
        .catch(() => {
          if (active) setLoading(false);
        });
    } else if (studentId) {
      analyticsService
        .getParentChildGamification(studentId)
        .then((res) => {
          if (!active) return;
          setLoading(false);
          if (res.error || !res.data) {
            setError(res.error || null);
            return;
          }
          setError(null);
          setGamification(res.data.gamification);
          setMyRank(null);
          setLeaderboard([]);
        })
        .catch(() => {
          if (active) setLoading(false);
        });
    }

    return () => {
      active = false;
    };
  }, [mode, studentId, refreshKey]);

  if (mode === 'parent' && !studentId) {
    return null;
  }

  if (!gamification && !error) {
    return null;
  }

  const levelBasePoints = gamification ? (gamification.level - 1) * 100 : 0;
  const progressIntoLevel = gamification
    ? Math.min(100, Math.max(0, gamification.total_points - levelBasePoints))
    : 0;

  return (
    <section
      data-testid={mode === 'student' ? 'student-gamification-section' : 'parent-gamification-section'}
      className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-xs space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Trophy className="w-5 h-5 text-amber-500" />
          <h2 className="text-base font-bold text-[#17213B] dark:text-white">
            {mode === 'student' ? t('gamificationHeading') : t('gamificationChildHeading')}
          </h2>
        </div>

        <button
          type="button"
          onClick={() => void reload()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{t('reloadProgressBtn')}</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
          {error}
        </div>
      )}

      {gamification && (
        <>
          {/* Summary Banner */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl bg-[#D8E8DC]/45 dark:bg-teal-950/40 border border-[#A8BDA6]/60 dark:border-teal-700/60 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#174E50] dark:text-teal-300">
                  {t('gamificationLevelLabel')} {gamification.level}
                </span>
                <span
                  data-testid="gamification-total-points"
                  className="font-mono font-extrabold text-sm text-[#17213B] dark:text-white"
                  dir="ltr"
                >
                  {gamification.total_points} {t('gamificationPointsUnit')}
                </span>
              </div>
              <div className="h-2 rounded-full bg-white/80 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-[#174E50] dark:bg-teal-400 transition-all"
                  style={{ width: `${progressIntoLevel}%` }}
                />
              </div>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                {t('gamificationNextLevelLabel')}: {gamification.next_level_points}{' '}
                {t('gamificationPointsUnit')}
              </p>
            </div>

            <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 p-4 flex items-center justify-between">
              <div>
                <p className="text-[#64748B] dark:text-slate-400 font-semibold">
                  {t('gamificationStreakLabel')}
                </p>
                <p
                  data-testid="gamification-streak-value"
                  className="text-xl font-extrabold text-amber-700 dark:text-amber-300 mt-0.5"
                >
                  {gamification.attendance_streak} {t('gamificationDaysUnit')}
                </p>
              </div>
              <Flame className="w-7 h-7 text-amber-500 shrink-0" />
            </div>

            <div className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 p-4 space-y-1">
              {mode === 'student' && myRank !== null ? (
                <>
                  <p className="text-[#64748B] dark:text-slate-400 font-semibold">
                    {t('gamificationRankLabel')}
                  </p>
                  <p className="text-xl font-extrabold text-[#174E50] dark:text-teal-300" dir="ltr">
                    #{myRank}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-[#64748B] dark:text-slate-400 font-semibold">
                    {t('gamificationBadgesTitle')}
                  </p>
                  <p className="text-xl font-extrabold text-[#174E50] dark:text-teal-300" dir="ltr">
                    {gamification.badges.length} / {ALL_BADGE_KEYS.length}
                  </p>
                </>
              )}
            </div>
          </div>

          {/* Points Breakdown Chips */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            {[
              { label: t('gamificationBreakdownAttendance'), pts: gamification.attendance_points },
              { label: t('gamificationBreakdownAssignments'), pts: gamification.assignment_points },
              { label: t('gamificationBreakdownExams'), pts: gamification.exam_points },
              { label: t('gamificationBreakdownExcellence'), pts: gamification.excellence_points },
              { label: t('gamificationBreakdownBonus'), pts: gamification.bonus_points },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/70 dark:bg-[#0D1520] p-2.5 text-center"
              >
                <p className="text-[11px] text-[#64748B] dark:text-slate-400">{item.label}</p>
                <p className="font-mono font-extrabold text-[#17213B] dark:text-white mt-0.5" dir="ltr">
                  +{item.pts}
                </p>
              </div>
            ))}
          </div>

          {/* Badges Showcase */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-[#17213B] dark:text-white">
              {t('gamificationBadgesTitle')}
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-xs">
              {ALL_BADGE_KEYS.map((badgeKey) => {
                const earned = gamification.badges.includes(badgeKey);
                return (
                  <div
                    key={badgeKey}
                    data-testid={`badge-card-${badgeKey}`}
                    className={`rounded-xl border p-2.5 flex flex-col items-center text-center gap-1.5 ${
                      earned
                        ? 'bg-amber-50/80 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-bold'
                        : 'bg-[#F8F7F2]/50 dark:bg-[#0D1520]/60 border-[#E6E8E2] dark:border-slate-800 text-[#94A3B8] dark:text-slate-500 opacity-75'
                    }`}
                  >
                    {earned ? <Medal className="w-4 h-4 text-amber-500" /> : <Lock className="w-4 h-4" />}
                    <span className="text-[11px] leading-tight">{t(BADGE_LABEL_KEY[badgeKey])}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Privacy-Safe Top 5 Group Leaderboard (Student mode only) */}
          {mode === 'student' && leaderboard.length > 0 && (
            <div data-testid="student-group-leaderboard" className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#17213B] dark:text-white">
                <Sparkles className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                <span>{t('studentGroupLeaderboardTitle')}</span>
              </div>
              <div className="space-y-1.5">
                {leaderboard.map((entry) => (
                  <div
                    key={`${entry.rank}-${entry.display_label}`}
                    className={`rounded-xl border px-3.5 py-2 flex items-center justify-between text-xs ${
                      entry.is_current_student
                        ? 'bg-[#D8E8DC]/60 dark:bg-teal-950/50 border-[#174E50] dark:border-teal-500 font-bold'
                        : 'bg-[#F8F7F2]/60 dark:bg-[#0D1520] border-[#E6E8E2] dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-extrabold text-[#174E50] dark:text-teal-300">
                        #{entry.rank}
                      </span>
                      <span className="text-[#17213B] dark:text-white">{entry.display_label}</span>
                      {entry.is_current_student && (
                        <span className="px-1.5 py-0.5 rounded bg-[#174E50] text-white text-[10px]">
                          {t('leaderboardYouTag')}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[#64748B] dark:text-slate-300" dir="ltr">
                      {entry.total_points} {t('gamificationPointsUnit')} &bull; L{entry.level}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recent Bonus Awards */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-[#17213B] dark:text-white">
              {t('recentBonusAwardsTitle')}
            </h3>
            {gamification.recent_bonuses.length === 0 ? (
              <p className="text-xs text-[#64748B] dark:text-slate-400">{t('noBonusAwardsYet')}</p>
            ) : (
              <div className="space-y-1.5">
                {gamification.recent_bonuses.map((award) => (
                  <div
                    key={award.id}
                    className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <Award className="w-4 h-4 text-amber-500 shrink-0" />
                      <span className="font-bold text-[#17213B] dark:text-white" dir="ltr">
                        +{award.points} {t('gamificationPointsUnit')}
                      </span>
                      <span className="text-[#26334A] dark:text-slate-200">{award.reason}</span>
                    </div>
                    <span className="text-[11px] text-[#64748B] dark:text-slate-400">
                      {award.awarded_by_name} &bull; {formatCairoDateTime(award.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
};
