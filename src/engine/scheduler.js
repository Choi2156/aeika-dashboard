/**
 * 서브컬처 게임 일정 예측 엔진 (Scheduler Engine)
 * 
 * 3단계 우선순위 시스템:
 *   1순위: is_fixed = true → 관리자 직접 주입 확정 데이터 (절대 덮어쓰지 않음)
 *   2순위: schedule_hints → "날짜 미확정이지만 이미 알려진 사실" 반영
 *   3순위: games_config 기본값 → 게임별 기본 패턴 주기 자동 연산
 */

// ─── 유틸리티 함수 (KST 표준화) ──────────────────────────
import {
  formatDateObj,
  parseDateStr,
  diffDays,
  addDaysToDate,
  getTodayDateKST,
  getKoreanDayName,
} from '../utils/dateKST.js';

/**
 * Date 객체를 'YYYY-MM-DD' 문자열로 변환
 */
export function formatDate(d) {
  return formatDateObj(d);
}

/**
 * 'YYYY-MM-DD' 문자열을 Date 객체로 변환 (시간 0시 고정)
 */
export function parseDate(dateStr) {
  return parseDateStr(dateStr);
}

/**
 * 두 날짜 사이의 일수 차이 (정수)
 */
export function getDaysDiff(startDate, endDate) {
  return diffDays(startDate, endDate);
}

/**
 * 기준 날짜에 일수를 더한 새 Date 반환
 */
export function addDays(date, days) {
  return addDaysToDate(date, days);
}

/**
 * 오늘 날짜 (KST 기준 0시 고정) 반환
 */
export function getToday() {
  return getTodayDateKST();
}

/**
 * 요일 인덱스(0~6)를 한국어 요일명으로 변환
 */
export function getKoreanDay(dayNum) {
  return getKoreanDayName(dayNum);
}

// ─── 버전 번호 처리 ──────────────────────────────────────

/**
 * 버전 문자열에서 "X.Y 후반" 같은 접미사를 제거하고 순수 버전 번호만 추출
 */
export function cleanVersion(versionStr) {
  if (!versionStr || typeof versionStr !== 'string') return '';
  return versionStr.replace(/\s*후반.*$/, '').trim();
}

/**
 * 다음 버전 번호를 계산
 * 
 * @param {string} currentVersion - 현재 버전 (예: "6.7")
 * @param {Object[]} hints - 해당 게임의 schedule_hints 배열
 * @returns {string} 다음 버전 번호
 */
export function getNextVersion(currentVersion, hints = []) {
  // 1순위: 힌트에서 next_version_number 확인
  const hint = hints.find(h => h.trigger_version === currentVersion);
  if (hint && hint.next_version_number) {
    return hint.next_version_number;
  }

  // 2순위: 기본 규칙 X.Y → X.(Y+1)
  const parts = currentVersion.split('.');
  if (parts.length === 2) {
    const major = parseInt(parts[0], 10);
    const minor = parseInt(parts[1], 10);
    return `${major}.${minor + 1}`;
  }

  // 파싱 불가 시 그대로 반환
  return currentVersion;
}

// ─── 핵심 예측 엔진 ──────────────────────────────────────

/**
 * 힌트 객체에 사전 등록된 예상 일정 보충 정보(평문 상세 설명 등)를 적용
 *
 * @param {Object} predEvent - 기본 생성된 예상 이벤트 객체
 * @param {Object|undefined} hint - 해당 버전의 schedule_hints 항목
 * @param {'update'|'half'|'stream'} kind - 예상 이벤트 유형
 * @returns {Object} 보충 정보가 병합된 예상 이벤트 객체
 */
function applyPredictionHintContent(predEvent, hint, kind) {
  if (!hint) return predEvent;

  const prefixMap = {
    update: 'update_',
    half: 'half_',
    stream: 'stream_',
  };
  const prefix = prefixMap[kind] || '';
  const patched = { ...predEvent };

  // 전반업데이트는 범용 필드(detail, title 등)를 바로 써서 간편하게 프리필할 수 있음
  const detailOverride =
    hint[`${prefix}detail`] ?? (kind === 'update' ? hint.detail : undefined);
  if (typeof detailOverride === 'string' && detailOverride.trim()) {
    patched.detail = detailOverride.trim();
  }

  const titleOverride =
    hint[`${prefix}title`] ?? (kind === 'update' ? hint.title : undefined);
  if (typeof titleOverride === 'string' && titleOverride.trim()) {
    patched.title = titleOverride.trim();
  }

  const timeOverride =
    hint[`${prefix}time`] ?? (kind === 'stream' ? hint.time : undefined);
  if (typeof timeOverride === 'string' && timeOverride.trim()) {
    patched.time = timeOverride.trim();
  }

  const linkOverride =
    hint[`${prefix}link`] ?? (kind === 'update' ? hint.link : undefined);
  if (typeof linkOverride === 'string' && linkOverride.trim()) {
    patched.link = linkOverride.trim();
  }

  const imgOverride =
    hint[`${prefix}img`] ?? (kind === 'update' ? hint.custom_img : undefined);
  if (typeof imgOverride === 'string' && imgOverride.trim()) {
    patched.custom_img = imgOverride.trim();
  }

  return patched;
}

/**
 * 확정 이벤트 + 힌트를 기반으로 예상 이벤트를 생성하여 전체 이벤트 목록을 반환
 * 
 * @param {Object} scheduleData - schedule_data.json 파싱 결과
 * @param {Object} hintsData - schedule_hints.json 파싱 결과
 * @param {Object} gamesConfig - 게임별 설정 (from gamesConfig.js)
 * @returns {Object[]} 전체 이벤트 배열 (확정 + 예상)
 */
export function processEvents(scheduleData, hintsData, gamesConfig) {
  const allEvents = [...scheduleData.events];
  const configs = scheduleData.games_config || {};
  const hintsByGame = {};

  // 힌트를 게임별로 그룹화
  if (hintsData && hintsData.hints) {
    for (const hint of hintsData.hints) {
      if (!hintsByGame[hint.game]) {
        hintsByGame[hint.game] = [];
      }
      hintsByGame[hint.game].push(hint);
    }
  }

  // 각 게임별로 예상 일정 생성
  for (const game of Object.keys(gamesConfig)) {
    const gameConfig = gamesConfig[game];
    if (!gameConfig) continue;
    const serverConfig = configs[game] || {};

    const gameHints = hintsByGame[game] || [];

    // 해당 게임의 가장 최신 확정 전반업데이트 찾기
    const fixedUpdates = allEvents.filter(
      e => e.game === game && e.is_fixed && e.type === '전반업데이트'
    );
    if (fixedUpdates.length === 0) continue;

    fixedUpdates.sort((a, b) => parseDate(b.date) - parseDate(a.date));
    const latestUpdate = fixedUpdates[0];
    const baseDate = parseDate(latestUpdate.date);
    const baseVersion = cleanVersion(latestUpdate.version);

    const baseHints = gameHints.find(h => h.trigger_version === baseVersion);
    let baseCycle = baseHints?.cycle_override || serverConfig.cycle || gameConfig.cycle;
    if (baseHints?.target_date) {
      baseCycle = getDaysDiff(baseDate, parseDate(baseHints.target_date));
    }
    const baseHalfCycle = baseHints?.half_cycle_override || serverConfig.halfCycle || gameConfig.halfCycle;
    const streamOffset = serverConfig.streamOffset || gameConfig.streamOffset;

    // --- [1] 현재 확정 버전의 후반업데이트 예상 생성 ---
    const hasFixedHalf = allEvents.some(
      e => e.game === game && e.type === '후반업데이트' && cleanVersion(e.version) === baseVersion
    );
    if (!hasFixedHalf) {
      const midDate = addDays(baseDate, baseHalfCycle);
      allEvents.push(applyPredictionHintContent({
        id: `${game}_${baseVersion}_half_pred`,
        game,
        version: `${baseVersion} 후반`,
        type: '후반업데이트',
        title: `${baseVersion} 버전 후반 픽업 전환`,
        date: formatDate(midDate),
        time: '',
        is_fixed: false,
        detail: '통상 주기 기준 예상 후반 픽업 전환일',
        custom_img: '',
        link: '',
      }, baseHints, 'half'));
    }

    // --- [2] 전반업데이트 차기 예상 생성 ---
    // 최신 확정 이후, 이미 확정된 다음 버전들이 연속적으로 존재하면 그 최장 미래 버전을 새로운 기준점으로 삼음
    let currentBaseVer = baseVersion;
    let currentBaseDate = baseDate;
    let currentBaseCycle = baseCycle;
    let nextVer = getNextVersion(currentBaseVer, gameHints);

    let hasFixedNextUpdate = allEvents.some(
      e => e.game === game && e.type === '전반업데이트' && cleanVersion(e.version) === nextVer && e.is_fixed
    );
    const visitedFixedVersions = new Set([currentBaseVer]);
    let hopCount = 0;
    while (hasFixedNextUpdate && hopCount < 10) {
      if (visitedFixedVersions.has(nextVer)) break;
      visitedFixedVersions.add(nextVer);
      hopCount++;
      const fixedNext = allEvents.find(
        e => e.game === game && e.type === '전반업데이트' && cleanVersion(e.version) === nextVer && e.is_fixed
      );
      currentBaseVer = nextVer;
      currentBaseDate = parseDate(fixedNext.date);
      const nextHint = gameHints.find(h => h.trigger_version === currentBaseVer);
      currentBaseCycle = nextHint?.cycle_override || serverConfig.cycle || gameConfig.cycle;
      if (nextHint?.target_date) {
        currentBaseCycle = getDaysDiff(currentBaseDate, parseDate(nextHint.target_date));
      }
      
      nextVer = getNextVersion(currentBaseVer, gameHints);
      hasFixedNextUpdate = allEvents.some(
        e => e.game === game && e.type === '전반업데이트' && cleanVersion(e.version) === nextVer && e.is_fixed
      );
    }

    // 최종 미래 기준점으로부터 '바로 다음 버전' 전반업데이트 예상을 생성
    let nextUpdateDate = addDays(currentBaseDate, currentBaseCycle);

    // 현재 기준 버전에 확정 end_date가 명시된 경우, 다음 버전 시작일이 그보다 이전이 되지 않도록 보정
    // 단, 명시적인 힌트(cycle_override 또는 target_date)가 존재하는 경우 힌트를 최우선으로 존중하여 낡은 end_date에 구속되지 않음
    const currentBaseEvent = allEvents.find(
      e => e.game === game && e.type === '전반업데이트' && cleanVersion(e.version) === currentBaseVer && e.end_date
    );
    const currentBaseHint = gameHints.find(h => h.trigger_version === currentBaseVer);
    const hasExplicitHint = Boolean(currentBaseHint?.cycle_override || currentBaseHint?.target_date);
    if (currentBaseEvent?.end_date && !hasExplicitHint) {
      const confirmedEnd = parseDate(currentBaseEvent.end_date);
      const minNextStart = addDays(confirmedEnd, 1);
      if (nextUpdateDate <= confirmedEnd) {
        nextUpdateDate = minNextStart;
      }
    }

    const nextHint = gameHints.find(h => h.trigger_version === nextVer);
    const nextPredId = `${game}_${nextVer}_update_pred`;
    const hasNextPred = allEvents.some(e => e.id === nextPredId || (e.game === game && e.type === '전반업데이트' && cleanVersion(e.version) === nextVer));
    
    if (!hasNextPred) {
      allEvents.push(applyPredictionHintContent({
        id: nextPredId,
        game,
        version: nextVer,
        type: '전반업데이트',
        title: `${nextVer} 버전 업데이트`,
        date: formatDate(nextUpdateDate),
        time: '',
        is_fixed: false,
        detail: '통상 주기 기준 예상 업데이트일',
        custom_img: '',
        link: '',
      }, nextHint, 'update'));
    }

    // --- [3] 다음 예상 버전의 후반업데이트 예상 생성 ---
    const nextHalfCycle = nextHint?.half_cycle_override || serverConfig.halfCycle || gameConfig.halfCycle;
    const nextHalfVerStr = `${nextVer} 후반`;
    const hasNextFixedHalf = allEvents.some(
      e => e.game === game && e.type === '후반업데이트' && cleanVersion(e.version) === nextVer
    );
    if (!hasNextFixedHalf) {
      const nextHalfDate = addDays(nextUpdateDate, nextHalfCycle);
      allEvents.push(applyPredictionHintContent({
        id: `${game}_${nextVer}_half_pred`,
        game,
        version: nextHalfVerStr,
        type: '후반업데이트',
        title: `${nextVer} 버전 후반 픽업 전환`,
        date: formatDate(nextHalfDate),
        time: '',
        is_fixed: false,
        detail: '통상 주기 기준 예상 후반 픽업 전환일',
        custom_img: '',
        link: '',
      }, nextHint, 'half'));
    }

    // --- [4] 공식방송 예상 생성 (유형별 정밀 연쇄 타겟팅) ---
    // 이미 확정 공식방송이 존재하는 버전은 건너뛰고 차기의 가장 최신 예상을 생성
    let streamTargetVer = nextVer;
    let streamTargetUpdateDate = nextUpdateDate;
    let hasFixedStream = allEvents.some(
      e => e.game === game && e.type === '공식방송' && cleanVersion(e.version) === streamTargetVer && e.is_fixed
    );

    if (hasFixedStream) {
      const nextNextVer = getNextVersion(streamTargetVer, gameHints);
      const streamTargetHint = gameHints.find(h => h.trigger_version === streamTargetVer);
      let streamTargetCycle = streamTargetHint?.cycle_override || serverConfig.cycle || gameConfig.cycle;
      if (streamTargetHint?.target_date) {
        streamTargetCycle = getDaysDiff(streamTargetUpdateDate, parseDate(streamTargetHint.target_date));
      }
      streamTargetUpdateDate = addDays(streamTargetUpdateDate, streamTargetCycle);
      streamTargetVer = nextNextVer;
    }

    const currentStreamHint = gameHints.find(h => h.trigger_version === streamTargetVer);
    const shouldSkipStream = currentStreamHint?.skip_stream === true;

    if (!shouldSkipStream) {
      let targetStreamDate;
      if (currentStreamHint?.stream_date_override) {
        targetStreamDate = parseDate(currentStreamHint.stream_date_override);
      } else {
        targetStreamDate = addDays(streamTargetUpdateDate, streamOffset);
      }

      const hasFixedOrPredStream = allEvents.some(
        e => e.game === game && e.type === '공식방송' && cleanVersion(e.version) === streamTargetVer
      );
      if (!hasFixedOrPredStream) {
        allEvents.push(applyPredictionHintContent({
          id: `${game}_${streamTargetVer}_stream_pred`,
          game,
          version: streamTargetVer,
          type: '공식방송',
          title: `${streamTargetVer} 버전 특별 방송`,
          date: formatDate(targetStreamDate),
          time: '',
          is_fixed: false,
          detail: '차기 버전 프리뷰 특별 방송 예상일',
          custom_img: '',
          link: '',
        }, currentStreamHint, 'stream'));
      }
    }
  }

  // 모든 이벤트에 start_date와 end_date 주입 (간트 차트 렌더링용)
  const processedEvents = allEvents.map((ev) => {
    const isUpdateType = ev.type === '전반업데이트' || ev.type === '후반업데이트';
    const duration = getEventDuration(ev, allEvents, gamesConfig, hintsData);
    const startD = parseDate(ev.date);
    const calculatedEndD = addDays(startD, duration - 1);
    const calculatedEndStr = formatDate(calculatedEndD);

    // 1. 오프라인 행사나 기타 이벤트는 수동 end_date를 그대로 보존
    if (!isUpdateType && ev.end_date) {
      return {
        ...ev,
        start_date: ev.date,
        end_date: ev.end_date,
      };
    }

    // 2. 전반/후반 업데이트의 경우:
    // - 수동 end_date가 없으면 -> 계산된 마감일(차기 버전 시작 전날) 주입
    // - 수동 end_date가 있더라도 차기 버전 시작일 이상으로 잘못 겹쳐 기입된 경우 -> 차기 버전 시작 전날로 자동 정제(Sanitize)
    // - 원본 수동 입력값(_raw_end_date)과 보정 여부(_end_date_clamped)를 보존하여 검증기가 결함을 감지할 수 있도록 함
    if (ev.end_date) {
      const manualEnd = parseDate(ev.end_date);
      if (manualEnd > calculatedEndD && isUpdateType) {
        return {
          ...ev,
          start_date: ev.date,
          end_date: calculatedEndStr,
          _raw_end_date: ev.end_date,
          _end_date_clamped: true,
        };
      }
      return {
        ...ev,
        start_date: ev.date,
        end_date: ev.end_date,
        ...(isUpdateType ? { _raw_end_date: ev.end_date } : {}),
      };
    }

    return {
      ...ev,
      start_date: ev.date,
      end_date: calculatedEndStr,
    };
  });

  // 3. 과거 오프라인 행사도 달력(CalendarView) 및 상세 일정(ListView 지난 일정) 아카이빙을 위해 전체 보존
  // (간트 차트 레인 노출 여부는 GanttView 내부에서 14일 기준으로 필터링)
  return processedEvents;
}

/**
 * 이벤트의 간트 차트 표시 기간(Duration)을 일 단위로 계산
 * 
 * @param {Object} event - 이벤트 객체
 * @param {Object[]} allEvents - 전체 이벤트 배열 (해당 게임의 전반업데이트 찾기용)
 * @param {Object} gamesConfig - 게임별 설정
 * @param {Object} hintsData - 전체 힌트 데이터 (schedule_hints.json)
 * @returns {number} 일 단위 기간
 */
export function getEventDuration(event, allEvents, gamesConfig, hintsData) {
  // 1. 이벤트 객체 자체에 지정된 duration이 있으면 최우선으로 사용
  if (typeof event.duration === 'number' && event.duration > 0) {
    return event.duration;
  }

  const gameConfig = gamesConfig[event.game];
  
  // 힌트 데이터에서 이 게임에 해당하는 힌트 목록 필터링
  const gameHints = [];
  if (hintsData && hintsData.hints) {
    const gameHintsList = hintsData.hints.filter(h => h.game === event.game);
    gameHints.push(...gameHintsList);
  }

  const cleanVer = cleanVersion(event.version);
  const currentHint = gameHints.find(h => h.trigger_version === cleanVer);
  let cycle = currentHint?.cycle_override || gameConfig?.cycle || 42;
  if (currentHint?.target_date && event.date) {
    cycle = Math.max(1, getDaysDiff(parseDate(event.date), parseDate(currentHint.target_date)));
  }

  if (event.type === '공식방송') {
    return 1;
  }

  if (event.type === '전반업데이트') {
    // 다음 버전의 확정/예상 전반업데이트가 존재하면 그 시작일 전날까지를 기간으로 삼아 자동 단축/연장 대응!
    const nextVer = getNextVersion(cleanVer, gameHints);
    // 1차: 버전 번호 일치하는 차기 업데이트 탐색
    let nextUpdate = allEvents.find(
      e => e.game === event.game && e.type === '전반업데이트' && cleanVersion(e.version) === nextVer
    );
    // 2차: 버전 명칭이 상이하더라도 시간 순으로 다음에 오는 전반업데이트 탐색 (안전망)
    if (!nextUpdate) {
      const curD = parseDate(event.date);
      const futureUpdates = allEvents.filter(
        e => e.game === event.game && e.type === '전반업데이트' && parseDate(e.date) > curD
      );
      if (futureUpdates.length > 0) {
        futureUpdates.sort((a, b) => parseDate(a.date) - parseDate(b.date));
        nextUpdate = futureUpdates[0];
      }
    }
    if (nextUpdate) {
      const startD = parseDate(event.date);
      const nextStartD = parseDate(nextUpdate.date);
      return Math.max(1, getDaysDiff(startD, nextStartD));
    }
    return cycle;
  }

  if (event.type === '후반업데이트') {
    // 후반업데이트는 해당 버전의 전반업데이트 '실제 렌더링 종료일'을 기준으로 연쇄 추적 계산하여 어긋남 오류 원천 소멸!
    const mainUpdate = allEvents.find(
      e => e.game === event.game && e.type === '전반업데이트' && cleanVersion(e.version) === cleanVer
    );
    if (mainUpdate) {
      const mainDuration = getEventDuration(mainUpdate, allEvents, gamesConfig, hintsData);
      const mainStart = parseDate(mainUpdate.date);
      const mainEnd = addDays(mainStart, mainDuration);
      const halfStart = parseDate(event.date);
      return Math.max(1, getDaysDiff(halfStart, mainEnd));
    }
    const halfCycle = currentHint?.half_cycle_override || gameConfig?.halfCycle || Math.floor(cycle / 2);
    return halfCycle;
  }

  // 2. '행사' 등 예측 시스템 외부의 기타 커스텀 유형들은 기본적으로 1일 표시 (end_date가 없을 경우)
  return 1;
}
