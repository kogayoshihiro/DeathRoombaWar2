import { describe, expect, it } from 'vitest';
import { createControllers } from '../src/ai';
import { MAP_IDS } from '../src/data/maps';
import { clonePresetUnits } from '../src/data/presets';
import { DEFAULT_MATCH_CONFIG } from '../src/data/rules';
import { MatchController, cpuFormation, defaultFormation } from '../src/simulation/match';
import { validateTeam } from '../src/shared/validation';
import type { MatchConfig } from '../src/shared/types';
import { unit } from './helpers';

const fast: MatchConfig = { ...DEFAULT_MATCH_CONFIG, battleTimeSec: 10, roundsToWin: 2, maxRounds: 4 };

function playRound(m: MatchController, blue = clonePresetUnits('phase1'), red = clonePresetUnits('phase1')) {
  m.startRound();
  m.beginPreparation();
  m.submitFormation('BLUE', blue);
  m.submitFormation('RED', red);
  m.lock();
  const b = m.createBattle();
  b.runToEnd(createControllers('tactical', 'tactical', { debug: false }));
  return m.finishRound();
}

describe('マッチ進行', () => {
  it('ラウンドの状態遷移と先取制', () => {
    const m = new MatchController(fast, 5);
    expect(m.phase).toBe('MAP_REVEAL');
    let guard = 0;
    while (!m.state.finished && guard++ < 10) {
      playRound(m);
      expect(m.phase).toBe('ROUND_RESULT');
      const next = m.advance();
      if (next === 'MATCH_RESULT') break;
      expect(m.phase).toBe('NEXT_ROUND');
    }
    expect(m.state.finished).toBe(true);
    expect(m.phase).toBe('MATCH_RESULT');
    const { wins } = m.state;
    expect(Math.max(wins.BLUE, wins.RED) >= fast.roundsToWin || m.state.round.round === fast.maxRounds).toBe(true);
  });

  it('最大ラウンド到達時は取得数で判定し、同数ならマッチ引き分け(引き分けは先取数に加算しない)', () => {
    const m = new MatchController({ ...fast, roundsToWin: 3, maxRounds: 1 }, 1);
    const s = playRound(m);
    m.advance();
    expect(m.state.finished).toBe(true);
    if (s.result.winner === null) {
      expect(m.state.winner).toBe('DRAW');
      expect(m.state.draws).toBe(1);
    } else expect(m.state.winner).toBe(s.result.winner);
  });

  it('無効な編成は確定できない', () => {
    const m = new MatchController(fast, 1);
    m.startRound();
    m.beginPreparation();
    const bad = Array.from({ length: 4 }, (_, i) => unit(`u${i}`, 'sr', { hp: 5, attack: 5, speed: 5 }));
    expect(m.submitFormation('BLUE', bad).ok).toBe(false);
    expect(m.setReady('BLUE', true)).toBe(false);
    expect(m.submitFormation('BLUE', clonePresetUnits('balanced')).ok).toBe(true);
    expect(m.setReady('BLUE', true)).toBe(true);
  });

  it('時間切れ時は最後の有効な編成を使用し、未提出なら前回編成→既定編成', () => {
    const m = new MatchController(fast, 2);
    m.startRound();
    m.beginPreparation();
    m.submitFormation('BLUE', clonePresetUnits('fast_few'));
    // 無効な再提出は最後の有効編成を上書きしない
    m.submitFormation('BLUE', []);
    const f = m.lock();
    expect(f.BLUE.units.map((u) => u.name)).toEqual(clonePresetUnits('fast_few').map((u) => u.name));
    expect(validateTeam(f.RED.units, fast, null, 'RED').ok).toBe(true);
    const b = m.createBattle();
    b.runToEnd(createControllers());
    m.finishRound();
    m.advance();
    m.startRound();
    m.beginPreparation();
    const f2 = m.lock();
    expect(f2.BLUE.units.map((u) => u.name)).toEqual(clonePresetUnits('fast_few').map((u) => u.name));
  });

  it('マップ選択: 指定順 / シャッフルバッグ(一巡するまで重複しない)', () => {
    const seq = new MatchController({ ...fast, mapSelection: 'sequence', mapList: ['corridor', 'warehouse'], maxRounds: 10, roundsToWin: 10 }, 1);
    const got: string[] = [];
    for (let i = 0; i < 3; i++) {
      seq.startRound();
      got.push(seq.state.round.mapId);
      seq.state.round.phase = 'ROUND_RESULT';
    }
    expect(got).toEqual(['corridor', 'warehouse', 'corridor']);
    const rnd = new MatchController({ ...fast, mapSelection: 'randomAll', maxRounds: 10, roundsToWin: 10 }, 9);
    const seen: string[] = [];
    for (let i = 0; i < MAP_IDS.length; i++) {
      rnd.startRound();
      seen.push(rnd.state.round.mapId);
    }
    expect(new Set(seen).size).toBe(MAP_IDS.length);
  });

  it('既定編成・CPU編成は常に有効', () => {
    for (const cfg of [fast, { ...fast, budget: 100 }, { ...fast, maxUnits: 2 }, { ...fast, budget: 40, minUnits: 1, maxUnits: 1 }]) {
      expect(validateTeam(defaultFormation(cfg), cfg, null, 'BLUE').errors).toEqual([]);
      for (const id of MAP_IDS) expect(validateTeam(cpuFormation(cfg, id, 1, 'RED'), cfg, null, 'RED').ok).toBe(true);
    }
  });

  it('ラウンド間で状態がリセットされる(新しい戦闘は中立床・満タンHPから)', () => {
    const m = new MatchController(fast, 3);
    playRound(m);
    m.advance();
    m.startRound();
    m.beginPreparation();
    m.lock();
    const b = m.createBattle();
    expect(b.territory.owned).toEqual([0, 0]);
    expect(b.units.every((u) => u.hpMilli === u.maxHpMilli)).toBe(true);
    expect(b.deployables.length).toBe(0);
    expect(b.score.cumulativeCellTicks).toEqual([0, 0]);
  });
});
