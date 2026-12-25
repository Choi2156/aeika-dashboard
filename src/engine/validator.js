/**
 * 서브컬처 게임 대시보드 일정 정합성 검증기 (Schedule Validator)
 * 
 * 기능:
 * 1. 타 게임 간 동일 날짜 대형 업데이트 동시 발생(충돌) 감지
 * 2. 동일 게임 내 중복 대형 패치 및 날짜 역전 치명적 오류 감지 (ERROR 승격)
 * 3. 게임별 통상 점검 요일(수/목/수-금) 이탈 감지 (힌트 객체 기반 유연 판정)
 * 4. 게임별 설정 기반 비정상 주기(표준 ±7일 초과) 감지
 * 5. 후반 업데이트 및 배너 마감일 정합성 검증
 * 6. 공식 방송의 버전 패치 전 방영 정합성 검증
 * 7. 오프라인 이벤트 및 행사의 날짜 유효성 및 기간 정합성 전수 검증
 */

import { parseDate, cleanVersion, getDaysDiff, formatDate, addDays } from './scheduler.js';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const HEURISTIC_MIN_DATE = '2026-11-01';

/**
 * 주기 또는 차기 시작일을 직접 제어하는 명시적 힌트인지 판정
 * (next_version_number, half_cycle_override, detail 프리필만 있는 힌트는 주기/요일 경고 면제 불가)
 */
function hasCycleOverrideHint(hint) {
  return Boolean(hint && (typeof hint.cycle_override === 'number' || Boolean(hint.target_date)));
}

function isWarningFlagged(event) {
  return Boolean(event && (event.has_warning === true || event.has_warning === 'true'));
}

/**
 * 본문의 연도 생략 가능 날짜(M/D)를 기준일(baseDateStr) ±120일 이내 가장 가까운 YYYY-MM-DD로 해석
 */
function resolveDetailDate(baseDateStr, yearOpt, month, day) {
  const m = parseInt(month, 10);
  const d = parseInt(day, 10);
  if (yearOpt) {
    const candidate = `${yearOpt}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return isValidCalendarDate(candidate) ? candidate : null;
  }
  const baseDate = parseDate(baseDateStr);
  const baseYear = baseDate.getUTCFullYear();
  let best = null;
  let bestAbsDiff = Infinity;
  for (const y of [baseYear - 1, baseYear, baseYear + 1]) {
    const candidate = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (!isValidCalendarDate(candidate)) continue;
    const diff = getDaysDiff(baseDate, parseDate(candidate));
    const absDiff = Math.abs(diff);
    if (absDiff <= 120 && absDiff < bestAbsDiff) {
      bestAbsDiff = absDiff;
      best = candidate;
    }
  }
  return best;
}

const PICKUP_BANNER_LINE_REGEX =
  /^✦\s*(?:신규\s*캐릭터|복각\s*캐릭터|신규\s*에이전트|복각\s*에이전트|신규\s*공명자|복각\s*공명자|신규\s*오퍼레이터|재구축\s*헤드헌팅|특별\s*허가\s*헤드헌팅|워프\s*기간|워프\s*지속|콜라보\s*복각|특수\s*복각|신규\s*콜라보\s*캐릭터|묶음\s*기원)/;

function isPickupBannerLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.startsWith('✦')) return false;
  return PICKUP_BANNER_LINE_REGEX.test(trimmed);
}

/**
 * 픽업/변조/튜닝/워프/기원/헤드헌팅 라인에서 종료일·시각(~ M/D [HH:MM]) 추출
 */
function extractBannerEndEntries(detail, baseDateStr) {
  if (!detail || typeof detail !== 'string' || !isValidCalendarDate(baseDateStr)) return [];
  const entries = [];
  const endPattern = /~\s*(?:(\d{4})[./-])?(\d{1,2})[./-](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/g;

  for (const line of detail.split(/\r?\n/)) {
    if (!isPickupBannerLine(line)) continue;
    let match;
    endPattern.lastIndex = 0;
    while ((match = endPattern.exec(line)) !== null) {
      const dateStr = resolveDetailDate(baseDateStr, match[1], match[2], match[3]);
      if (!dateStr) continue;
      entries.push({
        dateStr,
        hour: match[4] !== undefined ? parseInt(match[4], 10) : null,
        minute: match[5] !== undefined ? parseInt(match[5], 10) : null,
        raw: match[0].trim(),
      });
    }
  }
  return entries;
}

/**
 * YYYY-MM-DD 형식이면서 실제 그레고리력 달력에 존재하는 유효한 날짜인지 검증 (윤년 2월 29일/30일/31일 등 방어)
 */
export function isValidCalendarDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dateObj = new Date(Date.UTC(y, m - 1, d));
  return (
    dateObj.getUTCFullYear() === y &&
    dateObj.getUTCMonth() === m - 1 &&
    dateObj.getUTCDate() === d
  );
}

/**
 * 전체 이벤트 목록 및 게임 설정을 기반으로 정합성을 검증하고 진단 결과를 반환
 * 
 * @param {Array} allEvents - 전체 가공된 이벤트 배열
 * @param {Object} gamesConfig - GAMES_CONFIG 객체
 * @param {Object} hintsData - schedule_hints.json 파싱 데이터
 * @returns {Object} { isValid, errors, warnings, infos, offlineEventLogs, summary }
 */
export function validateSchedule(allEvents, gamesConfig = {}, hintsData = { hints: [] }) {
  const errors = [];
  const warnings = [];
  const infos = [];
  const offlineEventLogs = [];

  const hintsList = hintsData?.hints || [];
  const majorUpdates = allEvents.filter(e => e.type === '전반업데이트');
  const halfUpdates = allEvents.filter(e => e.type === '후반업데이트');

  // ─── [0] schedule_hints.json 자체 정합성 검증 ──────────────────
  for (const h of hintsList) {
    const label = `${h.game || '(미지정)'} ${h.trigger_version || '(버전없음)'}`;

    if (h.target_date !== undefined && h.target_date !== '' && !isValidCalendarDate(h.target_date)) {
      errors.push({
        type: 'HINT_INVALID_VALUE',
        game: h.game,
        version: h.trigger_version,
        message: `[힌트] ${label}: 유효하지 않은 target_date 값입니다 (${h.target_date}).`,
      });
    }
    if (h.stream_date_override !== undefined && h.stream_date_override !== '' && !isValidCalendarDate(h.stream_date_override)) {
      errors.push({
        type: 'HINT_INVALID_VALUE',
        game: h.game,
        version: h.trigger_version,
        message: `[힌트] ${label}: 유효하지 않은 stream_date_override 값입니다 (${h.stream_date_override}).`,
      });
    }
    if (typeof h.cycle_override === 'number' && (h.cycle_override < 20 || h.cycle_override > 65)) {
      errors.push({
        type: 'HINT_INVALID_VALUE',
        game: h.game,
        version: h.trigger_version,
        message: `[힌트] ${label}: cycle_override(${h.cycle_override})가 허용 범위(20~65일)를 벗어났습니다.`,
      });
    }
    if (typeof h.half_cycle_override === 'number') {
      const invalidLower = h.half_cycle_override <= 0;
      const invalidUpper = typeof h.cycle_override === 'number' && h.half_cycle_override >= h.cycle_override;
      if (invalidLower || invalidUpper) {
        errors.push({
          type: 'HINT_INVALID_VALUE',
          game: h.game,
          version: h.trigger_version,
          message: `[힌트] ${label}: half_cycle_override(${h.half_cycle_override})가 유효 범위를 벗어났습니다 (cycle_override=${h.cycle_override ?? '미지정'}).`,
        });
      }
    }

    const baseEvent = majorUpdates.find(
      u => u.game === h.game && cleanVersion(u.version) === String(h.trigger_version || '').trim() && u.is_fixed
    );
    if (!baseEvent || !isValidCalendarDate(baseEvent.date)) continue;

    if (typeof h.cycle_override === 'number' && h.target_date && isValidCalendarDate(h.target_date)) {
      const targetDiff = getDaysDiff(parseDate(baseEvent.date), parseDate(h.target_date));
      if (targetDiff !== h.cycle_override) {
        errors.push({
          type: 'HINT_TARGET_CYCLE_CONFLICT',
          game: h.game,
          version: h.trigger_version,
          message: `[힌트] ${label}: cycle_override(${h.cycle_override}일)와 target_date(${h.target_date}, 실제 차이 ${targetDiff}일)가 서로 충돌합니다.`,
        });
      }
    }

    const rawEnd = baseEvent._raw_end_date || baseEvent.end_date;
    if (rawEnd && isValidCalendarDate(rawEnd) && hasCycleOverrideHint(h)) {
      const impliedNext = h.target_date && isValidCalendarDate(h.target_date)
        ? h.target_date
        : formatDate(addDays(parseDate(baseEvent.date), h.cycle_override));
      const expectedNextFromEnd = formatDate(addDays(parseDate(rawEnd), 1));
      if (impliedNext !== expectedNextFromEnd) {
        warnings.push({
          type: 'HINT_END_DATE_CONFLICT',
          game: h.game,
          version: h.trigger_version,
          message: `[힌트] ${label}: 힌트 차기 시작일(${impliedNext})과 확정 end_date(${rawEnd}) 익일(${expectedNextFromEnd})이 일치하지 않습니다.`,
        });
      }
    }
  }

  // ─── [1] 오프라인 이벤트 / 행사 정합성 검증 ──────────────────
  const offlineEvents = allEvents.filter(
    e => e.type === '오프라인이벤트' || e.type === '행사'
  );

  for (const evt of offlineEvents) {
    if (!isValidCalendarDate(evt.date)) {
      errors.push({
        type: 'INVALID_DATE_FORMAT',
        game: evt.game,
        title: evt.title,
        message: `유효하지 않거나 실제 달력에 존재하지 않는 시작 날짜입니다: ${evt.date}`,
      });
      continue;
    }

    if (evt.end_date) {
      if (!isValidCalendarDate(evt.end_date)) {
        errors.push({
          type: 'INVALID_END_DATE_FORMAT',
          game: evt.game,
          title: evt.title,
          message: `유효하지 않거나 실제 달력에 존재하지 않는 종료 날짜입니다: ${evt.end_date}`,
        });
        continue;
      }

      if (evt.date > evt.end_date) {
        errors.push({
          type: 'DATE_RANGE_INVERTED',
          game: evt.game,
          title: evt.title,
          message: `종료일(${evt.end_date})이 시작일(${evt.date})보다 앞서 있습니다.`,
        });
        continue;
      }
    }

    const rangeStr = evt.end_date && evt.end_date !== evt.date 
      ? `${evt.date} - ${evt.end_date}` 
      : evt.date;

    offlineEventLogs.push({
      game: evt.game,
      title: evt.title,
      dateRange: rangeStr,
      status: 'OK',
      message: `날짜 포맷 및 행사 기간 정합성 정상 (버전 패치 주기와 무관한 오프라인 행사로 정상 승인)`,
    });
  }

  // ─── [2] 전반업데이트(메이저 패치) 검증 ─────────────────────────
  // ① 날짜 포맷 유효성 및 동일 일자 동시 패치 충돌/중복 검사
  const updatesByDate = new Map();
  for (const u of majorUpdates) {
    if (!isValidCalendarDate(u.date)) {
      errors.push({
        type: 'INVALID_UPDATE_DATE_FORMAT',
        game: u.game,
        version: u.version,
        message: `유효하지 않거나 실제 달력에 존재하지 않는 업데이트 날짜입니다: ${u.date}`,
      });
      continue;
    }

    if (!updatesByDate.has(u.date)) {
      updatesByDate.set(u.date, []);
    }
    updatesByDate.get(u.date).push(u);
  }

  for (const [date, updates] of updatesByDate.entries()) {
    if (updates.length > 1) {
      // 동일 게임 중복 패치 감지 (치명적 오류 ERROR)
      const gamesMap = new Map();
      for (const u of updates) {
        if (!gamesMap.has(u.game)) gamesMap.set(u.game, []);
        gamesMap.get(u.game).push(u);
      }
      for (const [gName, gUpdates] of gamesMap.entries()) {
        if (gUpdates.length > 1) {
          errors.push({
            type: 'DUPLICATE_GAME_UPDATE',
            game: gName,
            date,
            message: `${date}: 동일 게임(${gName})의 전반업데이트가 ${gUpdates.length}건 중복 등록되었습니다.`,
          });
        }
      }

      // 서로 다른 게임 간 대형 업데이트 충돌 (주의 경고 WARNING)
      const distinctGames = new Set(updates.map(u => u.game));
      if (distinctGames.size > 1) {
        const gameListStr = updates
          .map(u => `[${u.game} ${u.version || ''}${u.is_fixed ? ' 확정' : ' 예상'}]`)
          .join(', ');
        warnings.push({
          type: 'SAME_DAY_UPDATE_COLLISION',
          date,
          message: `${date}: 대형 업데이트 동일 일자 충돌 감지 -> ${gameListStr}`,
        });
      }
    }
  }

  // ② 게임별 통상 점검 요일 및 주기 검사
  for (const u of majorUpdates) {
    if (!isValidCalendarDate(u.date)) continue;
    const config = gamesConfig[u.game];
    if (!config) continue;

    if (u.end_date && u.date > u.end_date) {
      errors.push({
        type: 'DATE_RANGE_INVERTED',
        game: u.game,
        version: u.version,
        message: `${u.game} ${u.version} 배너 종료일(${u.end_date})이 시작일(${u.date})보다 앞서 있습니다.`,
      });
    }

    const uDate = parseDate(u.date);
    const dayOfWeek = uDate.getDay();
    const dayName = WEEKDAYS[dayOfWeek];

    // 요일 검사
    let isUnusual = false;
    let weekdayMsg = '';
    if (config.allowedWeekdays && Array.isArray(config.allowedWeekdays)) {
      if (!config.allowedWeekdays.includes(dayOfWeek)) {
        const allowedNames = config.allowedWeekdays.map(d => WEEKDAYS[d]).join('/');
        isUnusual = true;
        weekdayMsg = `${u.game} ${u.version} (${u.date} ${dayName}요일): 통상 허용 요일(${allowedNames})을 벗어난 요일입니다.`;
      }
    } else if (typeof config.standardWeekday === 'number') {
      if (dayOfWeek !== config.standardWeekday) {
        const stdName = WEEKDAYS[config.standardWeekday];
        isUnusual = true;
        weekdayMsg = `${u.game} ${u.version} (${u.date} ${dayName}요일): 통상 점검 요일(${stdName}요일)과 상이합니다.`;
      }
    }

    const cleanVer = cleanVersion(u.version);
    const matchingHint = hintsList.find(
      h => h.game === u.game && h.trigger_version === cleanVer
    );
    // 현재 버전의 시작 날짜를 결정한 직전 버전 힌트도 탐색
    const prevUpdate = majorUpdates
      .filter(other => other.game === u.game && other.date < u.date)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    const prevCleanVer = prevUpdate ? cleanVersion(prevUpdate.version) : null;
    const prevHint = prevCleanVer ? hintsList.find(h => h.game === u.game && h.trigger_version === prevCleanVer) : null;

    if (isUnusual) {
      // 명시적으로 주기/날짜를 제어하는 힌트(cycle_override / target_date)만 예외 판정에 사용
      const activeHint = hasCycleOverrideHint(matchingHint)
        ? matchingHint
        : (hasCycleOverrideHint(prevHint) ? prevHint : null);
      const hintReason = activeHint?.note || '사전 등록된 단축/연장 힌트 확인';
      if (u.is_fixed) {
        infos.push({
          type: 'KNOWN_WEEKDAY_EXCEPTION',
          game: u.game,
          version: u.version,
          date: u.date,
          message: `${weekdayMsg} (공식 확정된 일정으로 정상 승인)`,
        });
      } else if (activeHint) {
        const isConfirmedOrWarned =
          activeHint.cycle_confirmed === true ||
          isWarningFlagged(prevUpdate) ||
          isWarningFlagged(u);
        if (isConfirmedOrWarned) {
          infos.push({
            type: 'KNOWN_WEEKDAY_EXCEPTION',
            game: u.game,
            version: u.version,
            date: u.date,
            message: `${weekdayMsg} (힌트 확인: ${hintReason})`,
          });
        } else {
          warnings.push({
            type: 'UNVERIFIED_WEEKDAY_EXCEPTION_HINT',
            game: u.game,
            version: u.version,
            date: u.date,
            message: `${weekdayMsg} (힌트 확인 근거 cycle_confirmed 또는 has_warning 미표기 -> 검토 필요)`,
          });
        }
      } else {
        // 별도 사유 없이 비정규 요일로 예측된 경우만 주의 경고(WARNING) 발생
        warnings.push({
          type: 'UNUSUAL_WEEKDAY',
          game: u.game,
          version: u.version,
          date: u.date,
          message: `${weekdayMsg} (별도 단축/연장 힌트 없이 비정규 요일로 예측됨 -> 검토 필요)`,
        });
      }
    }

    // 주기 검사 (다음 버전과의 일수 차이 또는 힌트 확인)
    const nextUpdates = majorUpdates
      .filter(other => other.game === u.game && other.date > u.date)
      .sort((a, b) => a.date.localeCompare(b.date));

    const rawEnd = u._raw_end_date || u.end_date;

    if (nextUpdates.length > 0) {
      const nextU = nextUpdates[0];
      const cycleDays = getDaysDiff(parseDate(u.date), parseDate(nextU.date));
      const isActiveFrontier = !nextU.is_fixed;
      const hasExplicitCycleHint = hasCycleOverrideHint(matchingHint);
      const standardCycle = config.cycle || 42;
      const minCycle = standardCycle - 7;
      const maxCycle = standardCycle + 7;

      // 날짜 역전 치명적 오류 감지 (ERROR 승격)
      if (cycleDays <= 0) {
        errors.push({
          type: 'DATE_SEQUENCE_INVERTED',
          game: u.game,
          version: u.version,
          message: `${u.game} ${u.version} 시작일(${u.date})이 차기 버전(${nextU.version}) 시작일(${nextU.date}) 이상으로 역전되었습니다.`,
        });
      } else {
        const isOutOfRange = cycleDays < minCycle || cycleDays > maxCycle;
        const isNonStandardHinted = isActiveFrontier && hasExplicitCycleHint && cycleDays !== standardCycle;

        if (isNonStandardHinted) {
          const isConfirmedOrWarned = matchingHint.cycle_confirmed === true || isWarningFlagged(u);
          if (!isConfirmedOrWarned) {
            warnings.push({
              type: 'UNVERIFIED_IRREGULAR_CYCLE_HINT',
              game: u.game,
              version: u.version,
              cycleDays,
              message: `${u.game} ${u.version}: 진행 중 버전에 비표준 주기(${cycleDays}일, 표준 ${standardCycle}일) 힌트가 적용되었으나 cycle_confirmed 또는 has_warning 확인 근거가 없습니다.`,
            });
          } else if (isOutOfRange) {
            infos.push({
              type: 'KNOWN_IRREGULAR_CYCLE',
              game: u.game,
              version: u.version,
              cycleDays,
              message: `${u.game} ${u.version}: 변칙 주기 ${cycleDays}일 적용됨 (힌트: ${matchingHint.note || '사유 등록됨'})`,
            });
          }
        } else if (isOutOfRange) {
          if (hasExplicitCycleHint) {
            infos.push({
              type: 'KNOWN_IRREGULAR_CYCLE',
              game: u.game,
              version: u.version,
              cycleDays,
              message: `${u.game} ${u.version}: 변칙 주기 ${cycleDays}일 적용됨 (힌트: ${matchingHint.note || '사유 등록됨'})`,
            });
          } else if (u.date < '2026-08-01') {
            // 과거 히스토리 아카이브 데이터
            infos.push({
              type: 'HISTORICAL_CYCLE',
              game: u.game,
              version: u.version,
              cycleDays,
              message: `${u.game} ${u.version}: 과거 완료된 주기 ${cycleDays}일 (아카이브)`,
            });
          } else {
            warnings.push({
              type: 'ABNORMAL_CYCLE_WITHOUT_HINT',
              game: u.game,
              version: u.version,
              cycleDays,
              message: `${u.game} ${u.version}: 주기가 ${cycleDays}일로 산출되었습니다 (별도 힌트 없이 통상 ${standardCycle}일 대비 편차 발생).`,
            });
          }
        }
      }

      // 원본 배너 종료일(클램핑 우회) 겹침 및 공백 검사
      if (u._end_date_clamped === true || (rawEnd && rawEnd >= nextU.date)) {
        warnings.push({
          type: 'RAW_END_DATE_OVERLAP',
          game: u.game,
          version: u.version,
          message: `${u.game} ${u.version} 원본 배너 종료일(${rawEnd})이 다음 버전 시작일(${nextU.date})과 겹치거나 늦습니다.`,
        });
      } else if (rawEnd && isValidCalendarDate(rawEnd) && u.date >= HEURISTIC_MIN_DATE) {
        const expectedEnd = formatDate(addDays(parseDate(nextU.date), -1));
        if (rawEnd < expectedEnd) {
          warnings.push({
            type: 'VERSION_END_DATE_GAP',
            game: u.game,
            version: u.version,
            message: `${u.game} ${u.version} 종료일(${rawEnd})과 다음 버전 시작일(${nextU.date}) 사이에 빈 공백이 있습니다 (기대 종료일: ${expectedEnd}).`,
          });
        }
      }

      // 비대칭 후반 이동 → 버전 총 기간 동반 연장/변형 의심 감지
      if (isActiveFrontier && matchingHint?.cycle_confirmed !== true && !isWarningFlagged(u)) {
        const fixedHalf = halfUpdates.find(
          h => h.game === u.game && cleanVersion(h.version) === cleanVer && h.is_fixed && isValidCalendarDate(h.date)
        );
        if (fixedHalf) {
          const halfOffset = getDaysDiff(parseDate(u.date), parseDate(fixedHalf.date));
          const halfDuration = getDaysDiff(parseDate(fixedHalf.date), parseDate(nextU.date));
          const stdHalf = config.halfCycle || 21;
          const stdHalfDuration = standardCycle - stdHalf;
          if (
            halfOffset !== stdHalf &&
            cycleDays !== standardCycle &&
            (Math.abs(halfDuration - stdHalfDuration) <= 1 || cycleDays > standardCycle + 3)
          ) {
            warnings.push({
              type: 'ASYMMETRIC_PHASE_EXTENDED_CYCLE',
              game: u.game,
              version: u.version,
              message: `${u.game} ${u.version}: 후반 전환 간격(${halfOffset}일, 표준 ${stdHalf}일) 변동과 함께 버전 총 기간(${cycleDays}일, 표준 ${standardCycle}일 / 후반 ${halfDuration}일)도 변경되었습니다. 후반 시작일 기준 역산 오류 여부를 확인하세요.`,
            });
          }
        }
      }

      // 전반 본문(detail) 픽업 종료일 ↔ end_date 교차 검증
      if (u.is_fixed && u.date >= HEURISTIC_MIN_DATE && rawEnd && isValidCalendarDate(rawEnd) && u.detail) {
        const bannerEnds = extractBannerEndEntries(u.detail, u.date);
        const hasDayEndOnRawEnd = bannerEnds.some(
          e => e.dateStr === rawEnd && e.hour !== null && e.hour >= 11 && e.hour <= 23
        );
        const dawnEndOnRawEnd = bannerEnds.find(
          e => e.dateStr === rawEnd && e.hour !== null && e.hour < 6
        );
        if (dawnEndOnRawEnd && !hasDayEndOnRawEnd) {
          warnings.push({
            type: 'DAWN_END_BOUNDARY_SUSPECT',
            game: u.game,
            version: u.version,
            message: `${u.game} ${u.version}: 본문에 새벽 종료(${dawnEndOnRawEnd.dateStr} ${dawnEndOnRawEnd.raw})만 있고 같은 날 낮 종료가 없으나 end_date가 동일(${rawEnd})합니다. 당일 점검 시 end_date는 전날이어야 합니다.`,
          });
        }

        const maxAllowedBannerDate = formatDate(addDays(parseDate(rawEnd), 1));
        const stdEndDate = formatDate(addDays(parseDate(u.date), standardCycle - 1));
        const seenMismatch = new Set();
        for (const e of bannerEnds) {
          if (e.dateStr > maxAllowedBannerDate && !seenMismatch.has(e.dateStr)) {
            seenMismatch.add(e.dateStr);
            warnings.push({
              type: 'DETAIL_DATE_MISMATCH',
              game: u.game,
              version: u.version,
              message: `${u.game} ${u.version}: 본문 픽업 종료일(${e.dateStr})이 이벤트 end_date(${rawEnd}) 허용 범위(${maxAllowedBannerDate})를 초과합니다.`,
            });
          } else if (isActiveFrontier && e.dateStr === stdEndDate && rawEnd > e.dateStr && !seenMismatch.has(e.dateStr)) {
            seenMismatch.add(e.dateStr);
            warnings.push({
              type: 'DETAIL_DATE_MISMATCH',
              game: u.game,
              version: u.version,
              message: `${u.game} ${u.version}: 본문 픽업 종료일(${e.dateStr})은 표준 ${standardCycle}일 마감일과 일치하나 이벤트 end_date(${rawEnd})가 더 뒤로 밀려 있습니다.`,
            });
          }
        }
      }
    }
  }

  // ─── [3] 후반업데이트 정합성 검증 ─────────────────────────────
  // ─── [3] 후반업데이트 정합성 검증 ─────────────────────────────
  for (const half of halfUpdates) {
    if (!isValidCalendarDate(half.date)) {
      errors.push({
        type: 'INVALID_HALF_UPDATE_DATE_FORMAT',
        game: half.game,
        version: half.version,
        message: `유효하지 않거나 실제 달력에 존재하지 않는 후반 업데이트 날짜입니다: ${half.date}`,
      });
      continue;
    }

    if (half.end_date && !isValidCalendarDate(half.end_date)) {
      errors.push({
        type: 'INVALID_HALF_UPDATE_END_DATE_FORMAT',
        game: half.game,
        version: half.version,
        message: `유효하지 않거나 실제 달력에 존재하지 않는 후반 배너 종료 날짜입니다: ${half.end_date}`,
      });
      continue;
    }

    const cleanVer = cleanVersion(half.version);
    const mainUpdate = majorUpdates.find(
      u => u.game === half.game && cleanVersion(u.version) === cleanVer
    );

    if (mainUpdate) {
      if (half.date < mainUpdate.date) {
        errors.push({
          type: 'HALF_UPDATE_BEFORE_MAIN',
          game: half.game,
          version: half.version,
          message: `${half.game} ${half.version} 후반 업데이트 시작일(${half.date})이 전반 업데이트 시작일(${mainUpdate.date})보다 앞서 있습니다.`,
        });
      }

      // 차기 전반업데이트가 있는 경우 후반업데이트가 차기 시작일 이상인지 검사
      const nextMain = majorUpdates
        .filter(u => u.game === half.game && u.date > mainUpdate.date)
        .sort((a, b) => a.date.localeCompare(b.date))[0];

      if (nextMain && half.date >= nextMain.date) {
        errors.push({
          type: 'HALF_UPDATE_AFTER_NEXT_VERSION',
          game: half.game,
          version: half.version,
          message: `${half.game} ${half.version} 후반 시작일(${half.date})이 차기 버전(${nextMain.version}) 시작일(${nextMain.date})보다 늦거나 같습니다.`,
        });
      }

      // 전반/후반 종료일 일치 및 본문 날짜 교차 검증
      if (half.is_fixed && half.date >= HEURISTIC_MIN_DATE) {
        const halfRawEnd = half._raw_end_date || half.end_date;
        const mainRawEnd = mainUpdate._raw_end_date || mainUpdate.end_date;
        if (halfRawEnd && mainRawEnd && halfRawEnd !== mainRawEnd) {
          warnings.push({
            type: 'HALF_MAIN_END_DATE_MISMATCH',
            game: half.game,
            version: half.version,
            message: `${half.game} ${half.version} 후반 종료일(${halfRawEnd})과 전반 종료일(${mainRawEnd})이 일치하지 않습니다.`,
          });
        }

        const isActiveFrontier = !nextMain || !nextMain.is_fixed;
        if (isActiveFrontier && halfRawEnd && isValidCalendarDate(halfRawEnd) && half.detail) {
          const bannerEnds = extractBannerEndEntries(half.detail, half.date);
          const hasDayEndOnRawEnd = bannerEnds.some(
            e => e.dateStr === halfRawEnd && e.hour !== null && e.hour >= 11 && e.hour <= 23
          );
          const dawnEndOnRawEnd = bannerEnds.find(
            e => e.dateStr === halfRawEnd && e.hour !== null && e.hour < 6
          );
          if (dawnEndOnRawEnd && !hasDayEndOnRawEnd) {
            warnings.push({
              type: 'DAWN_END_BOUNDARY_SUSPECT',
              game: half.game,
              version: half.version,
              message: `${half.game} ${half.version}: 본문에 새벽 종료(${dawnEndOnRawEnd.dateStr} ${dawnEndOnRawEnd.raw})만 있고 같은 날 낮 종료가 없으나 end_date가 동일(${halfRawEnd})합니다. 당일 점검 시 end_date는 전날이어야 합니다.`,
            });
          }

          const nextDayStr = formatDate(addDays(parseDate(halfRawEnd), 1));
          const seenMismatch = new Set();
          for (const e of bannerEnds) {
            const isValidDayEnd = e.dateStr === halfRawEnd;
            const isValidDawnEnd = e.hour !== null && e.hour < 6 && e.dateStr === nextDayStr;
            if (!isValidDayEnd && !isValidDawnEnd && !seenMismatch.has(e.dateStr)) {
              seenMismatch.add(e.dateStr);
              warnings.push({
                type: 'DETAIL_DATE_MISMATCH',
                game: half.game,
                version: half.version,
                message: `${half.game} ${half.version}: 후반 본문 픽업 종료일(${e.dateStr}${e.hour !== null ? ` ${String(e.hour).padStart(2, '0')}:${String(e.minute).padStart(2, '0')}` : ''})이 end_date(${halfRawEnd})와 일치하지 않습니다.`,
              });
            }
          }
        }
      }
    }

    if (half.end_date && half.date > half.end_date) {
      errors.push({
        type: 'DATE_RANGE_INVERTED',
        game: half.game,
        version: half.version,
        message: `${half.game} ${half.version} 후반 배너 종료일(${half.end_date})이 시작일(${half.date})보다 앞서 있습니다.`,
      });
    }
  }

  // ─── [4] 공식 방송 정합성 검사 ────────────────────────────────
  const streams = allEvents.filter(e => e.type === '공식방송');
  for (const s of streams) {
    if (!isValidCalendarDate(s.date)) {
      errors.push({
        type: 'INVALID_STREAM_DATE_FORMAT',
        game: s.game,
        version: s.version,
        message: `유효하지 않거나 실제 달력에 존재하지 않는 공식방송 날짜입니다: ${s.date}`,
      });
      continue;
    }
    const cleanVer = cleanVersion(s.version);
    const relatedUpdate = majorUpdates.find(
      u => u.game === s.game && cleanVersion(u.version) === cleanVer
    );

    if (relatedUpdate) {
      if (s.date >= relatedUpdate.date) {
        if (s.date < '2026-08-01' && relatedUpdate.is_fixed) {
          infos.push({
            type: 'HISTORICAL_STREAM',
            game: s.game,
            version: s.version,
            message: `${s.game} ${s.version}: 과거 런칭 당일 동시 방송 이력 (${s.date})`,
          });
        } else {
          warnings.push({
            type: 'STREAM_AFTER_UPDATE',
            game: s.game,
            version: s.version,
            message: `${s.game} ${s.version} 공식방송일(${s.date})이 업데이트일(${relatedUpdate.date})보다 늦거나 같습니다.`,
          });
        }
      } else if (s.date >= HEURISTIC_MIN_DATE) {
        const offsetDays = getDaysDiff(parseDate(s.date), parseDate(relatedUpdate.date));
        if (offsetDays < 2 || offsetDays > 21) {
          warnings.push({
            type: 'STREAM_OFFSET_OUT_OF_RANGE',
            game: s.game,
            version: s.version,
            message: `${s.game} ${s.version} 공식방송일(${s.date})이 업데이트일(${relatedUpdate.date}) 기준 D-${offsetDays}로 정상 범위(D-2 ~ D-21)를 벗어났습니다.`,
          });
        }
      }
    }

    if (!s.is_fixed && parseDate(s.date).getDay() === 0) {
      infos.push({
        type: 'PREDICTED_STREAM_SUNDAY_NOTE',
        game: s.game,
        version: s.version,
        date: s.date,
        message: `${s.game} ${s.version} 예상 공식방송(${s.date})이 일요일로 산출되었습니다 — 직전 버전 기간·업데이트 요일 연쇄 점검 참고`,
      });
    }
  }

  // ─── [5] 일정 주의 경고(has_warning) 활성 목록 안내 ───────────────
  for (const e of allEvents) {
    if (e.has_warning === true || e.has_warning === 'true') {
      infos.push({
        type: 'ACTIVE_SCHEDULE_WARNING',
        game: e.game,
        version: e.version || e.title,
        date: e.date,
        message: `${e.game} ${e.version || e.title} (${e.date}): 일정 주의 경고 표시(has_warning)가 활성화되어 있습니다.`,
      });
    }
  }

  const isValid = errors.length === 0;

  return {
    isValid,
    errorCount: errors.length,
    warningCount: warnings.length,
    infoCount: infos.length,
    offlineCount: offlineEvents.length,
    totalEventsCount: allEvents.length,
    errors,
    warnings,
    infos,
    offlineEventLogs,
  };
}

/**
 * 검증 결과를 가독성 높은 텍스트/마크다운 리포트로 포맷팅
 * 
 * @param {Object} result - validateSchedule() 반환 객체
 * @returns {string} 마크다운 포맷 리포트 문자열
 */
export function formatValidationReport(result) {
  const lines = [];

  lines.push(`### [시스템 일정 정합성 검증 리포트]`);
  lines.push(`- **전체 검증 이벤트**: 총 ${result.totalEventsCount}건 (오프라인 행사 ${result.offlineCount}건 포함)`);
  lines.push(`- **최종 검증 상태**: ${result.errorCount > 0 ? '❌ 오류 발생 (ERROR)' : result.warningCount > 0 ? '⚠️ 주의 감지 (WARNING)' : '✅ 전체 정상 (PASS)'}`);
  lines.push(`- **오류**: ${result.errorCount}건 | **주의 경고**: ${result.warningCount}건 | **특이사항 안내**: ${result.infoCount}건`);
  lines.push('');

  // 1. 오프라인 이벤트 검증 내역
  lines.push(`#### 1. 오프라인 이벤트 및 행사 검증 (${result.offlineCount}건)`);
  if (result.offlineEventLogs.length === 0) {
    lines.push(`- 등록된 오프라인 이벤트 없음.`);
  } else {
    for (const log of result.offlineEventLogs) {
      lines.push(`- [${log.status}] **${log.game}** - ${log.title} (${log.dateRange})`);
      lines.push(`  └ ${log.message}`);
    }
  }
  lines.push('');

  // 2. 오류 항목
  if (result.errorCount > 0) {
    lines.push(`#### 2. 치명적 오류 (CRITICAL ERRORS) - 즉시 조치 필요`);
    for (const err of result.errors) {
      lines.push(`- ❌ **[${err.type}]** ${err.game || ''} ${err.version || err.title || ''}: ${err.message}`);
    }
    lines.push('');
  }

  // 3. 주의/경고 항목
  if (result.warningCount > 0) {
    lines.push(`#### ${result.errorCount > 0 ? '3' : '2'}. 감지된 주의 경고 (WARNINGS) - 확인 권장`);
    for (const warn of result.warnings) {
      lines.push(`- ⚠️ **[${warn.type}]** ${warn.message}`);
    }
    lines.push('');
  }

  // 4. 변칙 주기 등 안내 항목
  if (result.infoCount > 0) {
    lines.push(`#### 안내 사항 (INFORMATIONAL)`);
    for (const info of result.infos) {
      lines.push(`- ℹ️ **[${info.type}]** ${info.message}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
