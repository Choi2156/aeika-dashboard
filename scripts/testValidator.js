import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processEvents } from '../src/engine/scheduler.js';
import { validateSchedule } from '../src/engine/validator.js';
import { GAMES_CONFIG } from '../src/config/gamesConfig.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function loadJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, relPath), 'utf8'));
}

function runScenario(events, hints = []) {
  const scheduleData = {
    meta: { last_updated: '2026-12-25T14:00:00+09:00', schema_version: '2.0' },
    games_config: {},
    events,
  };
  const hintsData = { hints };
  const allEvents = processEvents(scheduleData, hintsData, GAMES_CONFIG);
  return {
    allEvents,
    result: validateSchedule(allEvents, GAMES_CONFIG, hintsData),
  };
}

function typesOf(list) {
  return new Set(list.map(x => x.type));
}

test('1. ZZZ 3.4 최초 오류(c5a30d5): 51일 미확인 힌트 + 후반 1/21 역산 감지 및 일요일 예상 방송 안내', () => {
  const events = [
    {
      id: 'EVT_ZZZ_20261202_0001',
      game: '젠레스 존 제로',
      version: '3.4',
      type: '전반업데이트',
      title: '3.4 버전',
      date: '2026-12-02',
      end_date: '2027-01-21',
      is_fixed: true,
      detail: '✦ 신규 에이전트: 태양을 가져온 자 [전반, 12/2 ~ 1/21 15:59]',
    },
    {
      id: 'EVT_ZZZ_20270101_0001',
      game: '젠레스 존 제로',
      version: '3.4 후반',
      type: '후반업데이트',
      title: '3.4 버전 후반',
      date: '2027-01-01',
      end_date: '2027-01-21',
      is_fixed: true,
      detail: '✦ 신규 에이전트: 카프카 [콜라보/후반, 1/1 13:00 ~ 1/21 15:59]',
    },
  ];
  const hints = [
    {
      game: '젠레스 존 제로',
      trigger_version: '3.4',
      cycle_override: 51,
      half_cycle_override: 30,
      target_date: '2027-01-22',
      note: '임시 51일 연장',
    },
  ];

  const { result } = runScenario(events, hints);
  const warnTypes = typesOf(result.warnings);
  const infoTypes = typesOf(result.infos);

  assert.ok(warnTypes.has('UNVERIFIED_IRREGULAR_CYCLE_HINT'), `missing UNVERIFIED_IRREGULAR_CYCLE_HINT in ${[...warnTypes]}`);
  assert.ok(warnTypes.has('UNVERIFIED_WEEKDAY_EXCEPTION_HINT'), `missing UNVERIFIED_WEEKDAY_EXCEPTION_HINT in ${[...warnTypes]}`);
  assert.ok(warnTypes.has('ASYMMETRIC_PHASE_EXTENDED_CYCLE'), `missing ASYMMETRIC_PHASE_EXTENDED_CYCLE in ${[...warnTypes]}`);
  assert.ok(infoTypes.has('PREDICTED_STREAM_SUNDAY_NOTE'), `missing PREDICTED_STREAM_SUNDAY_NOTE in ${[...infoTypes]}`);
});

test('2. ZZZ 3.4 부분 수정(af649ec): 전반 본문만 1/12로 고치고 end_date 1/21 유지 시 DETAIL_DATE_MISMATCH', () => {
  const events = [
    {
      id: 'EVT_ZZZ_20261202_0001',
      game: '젠레스 존 제로',
      version: '3.4',
      type: '전반업데이트',
      title: '3.4 버전',
      date: '2026-12-02',
      end_date: '2027-01-21',
      is_fixed: true,
      detail: '✦ 신규 에이전트: 태양을 가져온 자 [전반, 12/2 ~ 1/12 15:59]',
    },
    {
      id: 'EVT_ZZZ_20270101_0001',
      game: '젠레스 존 제로',
      version: '3.4 후반',
      type: '후반업데이트',
      title: '3.4 버전 후반',
      date: '2027-01-01',
      end_date: '2027-01-21',
      is_fixed: true,
      detail: '✦ 신규 에이전트: 카프카 [콜라보/후반, 1/1 13:00 ~ 1/21 15:59]',
    },
  ];
  const hints = [
    {
      game: '젠레스 존 제로',
      trigger_version: '3.4',
      cycle_override: 51,
      half_cycle_override: 30,
      target_date: '2027-01-22',
    },
  ];

  const { result } = runScenario(events, hints);
  assert.ok(typesOf(result.warnings).has('DETAIL_DATE_MISMATCH'));
});

test('3. HSR 4.8 새벽 04:59 오독(Case 11): end_date를 2/1로 기입 시 DAWN_END_BOUNDARY_SUSPECT', () => {
  const events = [
    {
      id: 'EVT_HSR_20261223_0001',
      game: '붕괴: 스타레일',
      version: '4.8',
      type: '전반업데이트',
      title: '4.8 버전',
      date: '2026-12-23',
      end_date: '2027-02-01',
      is_fixed: true,
      detail: '✦ 신규 콜라보 캐릭터: 엘렌 조 [신규/버전 전체] (12/23 ~ 2/1 04:59)',
    },
    {
      id: 'EVT_HSR_20270113_0001',
      game: '붕괴: 스타레일',
      version: '4.8 후반',
      type: '후반업데이트',
      title: '4.8 버전 후반',
      date: '2027-01-13',
      end_date: '2027-02-01',
      is_fixed: true,
      detail: '✦ 복각 캐릭터: 5★ 어벤츄린·웨이브 [후반, 1/13 ~ 2/1 04:59]',
    },
  ];
  const hints = [
    {
      game: '붕괴: 스타레일',
      trigger_version: '4.8',
      cycle_override: 41,
      target_date: '2027-02-02',
      cycle_confirmed: true,
    },
  ];

  const { result } = runScenario(events, hints);
  assert.ok(typesOf(result.warnings).has('DAWN_END_BOUNDARY_SUSPECT'));
});

test('4. WW 4.0 정상 복합 종료(패스 04:59 + 튜닝 12:59): 오탐 경고 0건', () => {
  const events = [
    {
      id: 'EVT_WW_20261222_0001',
      game: '명조',
      version: '4.0',
      type: '전반업데이트',
      title: '4.0 버전',
      date: '2026-12-22',
      end_date: '2027-02-01',
      is_fixed: true,
      detail: [
        '✦ 신규 공명자: 5★ 안나 [전반, 12/22 ~ 1/14 10:59]',
        '✦ 콜라보 복각(분홍): 루시, 레베카 (12/22 ~ 2/1 12:59)',
      ].join('\n'),
    },
    {
      id: 'EVT_WW_20270114_0001',
      game: '명조',
      version: '4.0 후반',
      type: '후반업데이트',
      title: '4.0 버전 후반',
      date: '2027-01-14',
      end_date: '2027-02-01',
      is_fixed: true,
      detail: '✦ 신규 공명자: 5★ 루시엘 [후반, 1/14 11:00 ~ 2/1 12:59]',
    },
  ];
  const hints = [
    {
      game: '명조',
      trigger_version: '4.0',
      cycle_override: 42,
      half_cycle_override: 23,
      target_date: '2027-02-02',
      cycle_confirmed: true,
    },
  ];

  const { result } = runScenario(events, hints);
  assert.equal(result.errorCount, 0);
  assert.equal(result.warningCount, 0, JSON.stringify(result.warnings));
});

test('5. 힌트 내부 모순: HINT_TARGET_CYCLE_CONFLICT, HINT_END_DATE_CONFLICT, HINT_INVALID_VALUE', () => {
  const events = [
    {
      id: 'EVT_GNS_20261216_0001',
      game: '원신',
      version: '7.3',
      type: '전반업데이트',
      title: '7.3 버전',
      date: '2026-12-16',
      end_date: '2027-01-26',
      is_fixed: true,
      detail: '✦ 신규 캐릭터: 테스트',
    },
  ];
  const hints = [
    {
      game: '원신',
      trigger_version: '7.3',
      cycle_override: 45,
      target_date: '2027-01-27', // 실제 차이 42일 != 45일
    },
    {
      game: '명조',
      trigger_version: '9.9',
      cycle_override: 10, // 범위(20~65) 이탈
      half_cycle_override: 12, // cycle_override 이상
      target_date: '2027-02-31', // 무효 날짜
    },
  ];

  const { result } = runScenario(events, hints);
  const errTypes = typesOf(result.errors);
  assert.equal(result.isValid, false);
  assert.ok(errTypes.has('HINT_TARGET_CYCLE_CONFLICT'));
  assert.ok(errTypes.has('HINT_INVALID_VALUE'));

  const conflictEvents = [
    {
      id: 'EVT_ZZZ_20261202_0001',
      game: '젠레스 존 제로',
      version: '3.4',
      type: '전반업데이트',
      title: '3.4 버전',
      date: '2026-12-02',
      end_date: '2027-01-12',
      is_fixed: true,
      detail: '✦ 신규 에이전트: 테스트',
    },
  ];
  const conflictHints = [
    {
      game: '젠레스 존 제로',
      trigger_version: '3.4',
      cycle_override: 43,
      target_date: '2027-01-14',
      cycle_confirmed: true,
    },
  ];
  const { result: res2 } = runScenario(conflictEvents, conflictHints);
  assert.ok(typesOf(res2.warnings).has('HINT_END_DATE_CONFLICT'));
});

test('6. 원본 end_date 클램핑 겹침·공백·전후반 불일치 검출', () => {
  const overlapEvents = [
    {
      id: 'EVT_GNS_20261104_0001',
      game: '원신',
      version: '7.2',
      type: '전반업데이트',
      title: '7.2 버전',
      date: '2026-11-04',
      end_date: '2026-12-16', // 차기 12/16과 겹침 -> 클램핑됨
      is_fixed: true,
      detail: '✦ 신규 캐릭터: 테스트',
    },
    {
      id: 'EVT_GNS_20261216_0001',
      game: '원신',
      version: '7.3',
      type: '전반업데이트',
      title: '7.3 버전',
      date: '2026-12-16',
      end_date: '2027-01-24', // 1/25~1/26 공백
      is_fixed: true,
      detail: '✦ 신규 캐릭터: 테스트',
    },
    {
      id: 'EVT_GNS_20270105_0001',
      game: '원신',
      version: '7.3 후반',
      type: '후반업데이트',
      title: '7.3 후반',
      date: '2027-01-05',
      end_date: '2027-01-26', // 전반 end_date(1/24)와 불일치
      is_fixed: true,
      detail: '✦ 복각 캐릭터: 테스트',
    },
  ];

  const { result } = runScenario(overlapEvents, []);
  const warnTypes = typesOf(result.warnings);
  assert.ok(warnTypes.has('RAW_END_DATE_OVERLAP'));
  assert.ok(warnTypes.has('VERSION_END_DATE_GAP'));
  assert.ok(warnTypes.has('HALF_MAIN_END_DATE_MISMATCH'));
});

test('7. 비주기 힌트(next_version_number/half_cycle_override만 보유)는 주기·요일 경고를 은폐하지 못함', () => {
  const events = [
    {
      id: 'EVT_GNS_20261104_0001',
      game: '원신',
      version: '7.2',
      type: '전반업데이트',
      title: '7.2 버전',
      date: '2026-11-04',
      end_date: '2026-12-03',
      is_fixed: true,
      detail: '✦ 신규 캐릭터: 테스트',
    },
    {
      id: 'EVT_GNS_20261204_0001',
      game: '원신',
      version: '7.3',
      type: '전반업데이트',
      title: '7.3 버전',
      date: '2026-12-04', // 금요일 (비정규), 30일 주기
      end_date: '2027-01-14',
      is_fixed: false,
      detail: '예상',
    },
  ];
  const hints = [
    {
      game: '원신',
      trigger_version: '7.2',
      next_version_number: '7.3',
      half_cycle_override: 20,
      note: '버전 번호/후반만 기재',
    },
  ];

  const { result } = runScenario(events, hints);
  const warnTypes = typesOf(result.warnings);
  assert.ok(warnTypes.has('ABNORMAL_CYCLE_WITHOUT_HINT'));
  assert.ok(warnTypes.has('UNUSUAL_WEEKDAY'));
});

test('8. 공식방송 과도한 오프셋(D-25/D-1)은 경고, 정상(D-6/D-14)은 무경고', () => {
  const base = {
    id: 'EVT_GNS_20261216_0001',
    game: '원신',
    version: '7.3',
    type: '전반업데이트',
    title: '7.3 버전',
    date: '2026-12-16',
    end_date: '2027-01-26',
    is_fixed: true,
    detail: '✦ 신규 캐릭터: 테스트',
  };
  const { result: tooEarly } = runScenario([
    base,
    { id: 'S1', game: '원신', version: '7.3', type: '공식방송', title: '방송', date: '2026-11-21', time: '21:00', is_fixed: true, detail: '' },
  ]);
  const { result: tooLate } = runScenario([
    base,
    { id: 'S2', game: '원신', version: '7.3', type: '공식방송', title: '방송', date: '2026-12-15', time: '21:00', is_fixed: true, detail: '' },
  ]);
  const { result: okD6 } = runScenario([
    base,
    { id: 'S3', game: '원신', version: '7.3', type: '공식방송', title: '방송', date: '2026-12-10', time: '21:00', is_fixed: true, detail: '' },
  ]);
  const { result: okD14 } = runScenario([
    base,
    { id: 'S4', game: '원신', version: '7.3', type: '공식방송', title: '방송', date: '2026-12-02', time: '21:00', is_fixed: true, detail: '' },
  ]);

  assert.ok(typesOf(tooEarly.warnings).has('STREAM_OFFSET_OUT_OF_RANGE'));
  assert.ok(typesOf(tooLate.warnings).has('STREAM_OFFSET_OUT_OF_RANGE'));
  assert.equal(typesOf(okD6.warnings).has('STREAM_OFFSET_OUT_OF_RANGE'), false);
  assert.equal(typesOf(okD14.warnings).has('STREAM_OFFSET_OUT_OF_RANGE'), false);
});

test('9. 실제 라이브 데이터 전체: 0 ERROR / 0 WARNING 통과', () => {
  const scheduleData = loadJson('public/data/schedule_data.json') || { events: [] };
  const updatesData = loadJson('public/data/schedule_updates.json') || [];
  const hintsData = loadJson('public/data/schedule_hints.json') || { hints: [] };

  const mergedMap = new Map();
  for (const evt of scheduleData.events || []) {
    if (evt?.id) mergedMap.set(evt.id, evt);
  }
  for (const evt of Array.isArray(updatesData) ? updatesData : []) {
    if (evt?.id) {
      mergedMap.set(evt.id, mergedMap.has(evt.id) ? { ...mergedMap.get(evt.id), ...evt } : evt);
    }
  }
  const allEvents = processEvents({ ...scheduleData, events: [...mergedMap.values()] }, hintsData, GAMES_CONFIG);
  const result = validateSchedule(allEvents, GAMES_CONFIG, hintsData);

  assert.equal(result.errorCount, 0, JSON.stringify(result.errors, null, 2));
  assert.equal(result.warningCount, 0, JSON.stringify(result.warnings, null, 2));
});
