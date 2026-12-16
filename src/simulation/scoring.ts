import type { ScoreBreakdown, ScoreState, TeamId } from '../shared/types';

/**
 * 得点計算(仕様 4.3)
 *   C_i = Σ[A_i(tick)]/T_ticks,  F_i = A_i(T),  Score = 10000 × (wc·C + wf·F)
 * 判定には整数の厳密値 exactKey = wc% × cumCellTicks + wf% × ownedCells × T_ticks を用いる
 * (N×T×100 倍した値。両陣営で共通の倍率なので大小比較が丸め誤差なしで行える)。
 */
export function scoreBreakdown(
  s: ScoreState,
  teamIdx: 0 | 1,
  cumulativeWeightPct: number,
  denominatorTicks: number,
): ScoreBreakdown {
  const N = s.totalCells;
  const T = Math.max(1, denominatorTicks);
  const wc = cumulativeWeightPct;
  const wf = 100 - cumulativeWeightPct;
  const cum = s.cumulativeCellTicks[teamIdx];
  const owned = s.ownedCells[teamIdx];
  const averageShare = N > 0 ? cum / (N * T) : 0;
  const finalShare = N > 0 ? owned / N : 0;
  const cumulativePoints = (10000 * wc * averageShare) / 100;
  const finalPoints = (10000 * wf * finalShare) / 100;
  return {
    averageShare,
    finalShare,
    cumulativePoints,
    finalPoints,
    total: cumulativePoints + finalPoints,
    exactKey: wc * cum + wf * owned * T,
  };
}

export function bothBreakdowns(
  s: ScoreState,
  cumulativeWeightPct: number,
  denominatorTicks: number,
): Record<TeamId, ScoreBreakdown> {
  return {
    BLUE: scoreBreakdown(s, 0, cumulativeWeightPct, denominatorTicks),
    RED: scoreBreakdown(s, 1, cumulativeWeightPct, denominatorTicks),
  };
}

/** 厳密比較による勝者(同点は null) */
export function scoreWinner(b: Record<TeamId, ScoreBreakdown>): TeamId | null {
  if (b.BLUE.exactKey > b.RED.exactKey) return 'BLUE';
  if (b.RED.exactKey > b.BLUE.exactKey) return 'RED';
  return null;
}

/** HUD用: 現在確定している累積獲得点(80%部分) */
export function liveCumulativePoints(s: ScoreState, teamIdx: 0 | 1, cumulativeWeightPct: number, totalTicks: number): number {
  if (s.totalCells === 0) return 0;
  return (10000 * cumulativeWeightPct * s.cumulativeCellTicks[teamIdx]) / (100 * s.totalCells * totalTicks);
}

/** HUD用: 今の占有率で終了した場合の参考値 */
export function projectedScoreIfEndedNow(s: ScoreState, teamIdx: 0 | 1, cumulativeWeightPct: number, totalTicks: number): number {
  if (s.totalCells === 0) return 0;
  const remaining = Math.max(0, totalTicks - s.elapsedTicks);
  const cum = s.cumulativeCellTicks[teamIdx] + s.ownedCells[teamIdx] * remaining;
  return (
    (10000 * cumulativeWeightPct * cum) / (100 * s.totalCells * totalTicks) +
    (10000 * (100 - cumulativeWeightPct) * s.ownedCells[teamIdx]) / (100 * s.totalCells)
  );
}
