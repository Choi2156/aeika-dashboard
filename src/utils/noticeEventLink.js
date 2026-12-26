import { getKoreanDayName, parseDateStr } from './dateKST.js';

function normalizeVersion(versionStr) {
  if (!versionStr || typeof versionStr !== 'string') return '';
  return versionStr.replace(/\s*후반.*$/, '').trim();
}

/**
 * 공지 related_events의 단일 참조(문자열 ID 또는 { game, version, type } 선택자)를 실제 이벤트로 해석
 */
export function resolveNoticeEventRef(ref, events = []) {
  if (!ref || !Array.isArray(events) || events.length === 0) return null;

  if (typeof ref === 'string') {
    const id = ref.trim();
    if (!id) return null;
    return events.find((ev) => ev && ev.id === id) || null;
  }

  if (typeof ref === 'object') {
    if (ref.id) {
      const byId = events.find((ev) => ev && ev.id === ref.id);
      if (byId) return byId;
    }
    const { game, version, type } = ref;
    if (!game || !version) return null;
    const targetVer = normalizeVersion(String(version));
    return (
      events.find((ev) => {
        if (!ev || ev.game !== game) return false;
        if (type && ev.type !== type) return false;
        return normalizeVersion(ev.version) === targetVer;
      }) || null
    );
  }

  return null;
}

/**
 * 공지에 연결된 관련 일정 목록을 중복 없이 순서대로 반환
 */
export function getRelatedEventsForNotice(notice, events = []) {
  const refs = notice?.related_events;
  if (!Array.isArray(refs) || refs.length === 0 || !Array.isArray(events) || events.length === 0) {
    return [];
  }
  const seen = new Set();
  const resolved = [];
  for (const ref of refs) {
    const ev = resolveNoticeEventRef(ref, events);
    if (!ev || !ev.id || seen.has(ev.id)) continue;
    seen.add(ev.id);
    resolved.push(ev);
  }
  return resolved;
}

/**
 * 특정 일정에 연결된 공지 목록을 최신 등록일 순으로 반환 (역방향 자동 조회)
 */
export function getRelatedNoticesForEvent(event, notices = [], events = []) {
  if (!event?.id || !Array.isArray(notices) || notices.length === 0) return [];
  const lookupEvents = Array.isArray(events) && events.length > 0 ? events : [event];

  return notices
    .filter((notice) => {
      const refs = notice?.related_events;
      if (!Array.isArray(refs) || refs.length === 0) return false;
      return refs.some((ref) => {
        if (typeof ref === 'string') return ref.trim() === event.id;
        const resolved = resolveNoticeEventRef(ref, lookupEvents);
        return Boolean(resolved && resolved.id === event.id);
      });
    })
    .sort((a, b) => {
      const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
      if (dateCmp !== 0) return dateCmp;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
}

const SHORT_GAME_LABELS = {
  '원신': '원신',
  '붕괴: 스타레일': '스타레일',
  '젠레스 존 제로': '젠존제',
  '명조': '명조',
  '명일방주: 엔드필드': '엔드필드',
};

export function getShortGameLabel(game) {
  return SHORT_GAME_LABELS[game] || game || '';
}

/**
 * 공지 모달 관련 일정 카드용 짧은 버전/유형 태그 (예: v3.4, v3.4 후반, v3.5 방송, 행사)
 */
export function formatRelatedEventTag(event) {
  if (!event) return '';
  const rawVer = String(event.version || '').trim();
  const isOffline = event.type === '오프라인이벤트' || event.type === '행사';
  if (isOffline || !rawVer || /^(?:행사|이벤트|콜라보)$/.test(rawVer)) {
    return '행사';
  }
  const normalized = rawVer.replace(/^v/i, '');
  const verLabel = /^\d/.test(normalized) ? `v${normalized}` : normalized;
  if (event.type === '공식방송') return `${verLabel} 방송`;
  return verLabel;
}

function formatShortMMDD(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '';
  return `${dateStr.slice(5, 7)}/${dateStr.slice(8, 10)}`;
}

/**
 * 공지 모달 관련 일정 카드용 짧은 날짜/기간 표기
 */
export function formatRelatedEventPeriod(event) {
  if (!event) return '';
  const startStr = event.start_date || event.date || '';
  const endStr = event.end_date || '';
  if (!startStr) return '';

  const isSingle = event.type === '공식방송' || !endStr || endStr === startStr;
  if (isSingle) {
    const dayName = getKoreanDayName(parseDateStr(startStr).getDay());
    const base = `${formatShortMMDD(startStr)}${dayName ? `(${dayName})` : ''}`;
    return event.time ? `${base} ${event.time}` : base;
  }
  return `${formatShortMMDD(startStr)} ~ ${formatShortMMDD(endStr)}`;
}
