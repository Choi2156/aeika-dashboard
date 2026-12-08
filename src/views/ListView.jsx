import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { History, ChevronUp, ChevronDown, RotateCcw, Search, X, AlertTriangle } from 'lucide-react';
import {
  getCleanSummaryText,
  cleanEventDisplayTitle,
  formatEventVersion,
  hasScheduleWarning,
  extractWarningSummary,
} from '../utils/eventTextParser';
import {
  getTodayStrKST,
  formatDisplayDate,
  parseDateStr,
  getKoreanDayName,
  diffDays,
} from '../utils/dateKST';
import '../styles/ListView.css';

const TYPE_DISPLAY_NAMES = {
  전반업데이트: '버전 업데이트',
  후반업데이트: '후반 픽업',
  공식방송: '특별 방송',
  오프라인이벤트: '오프라인 행사',
  행사: '오프라인 행사',
};

const TYPE_BADGE_MODIFIERS = {
  전반업데이트: 'update',
  후반업데이트: 'half',
  공식방송: 'stream',
  오프라인이벤트: 'offline',
  행사: 'offline',
};

function getCardStatusPill(event, todayStr) {
  if (!event || !event.date) return null;
  const startStr = event.date || event.start_date;
  const endStr = event.end_date || startStr;
  const dStart = diffDays(todayStr, startStr);

  if (startStr === todayStr) {
    return { label: 'TODAY', variant: 'today' };
  }
  if (dStart > 0) {
    return {
      label: `D-${dStart}`,
      variant: dStart <= 3 ? 'imminent' : 'upcoming',
    };
  }
  if (todayStr > startStr && todayStr <= endStr) {
    return { label: '진행 중', variant: 'ongoing' };
  }
  return { label: '종료', variant: 'past' };
}

/**
 * ListView v2.0.0 — Unified Bounded Vertical Cover-Flow Timeline
 * - 간트·캘린더와 동일한 상단 고정 높이 글래스 스테이지 + 하단 허브 통합 구조
 * - 브라우저 전체 스크롤 대신 스테이지 내부 스크롤로 TODAY(또는 가장 임박한 일정) 중앙 배치
 * - 비중앙 카드 클릭 시 중앙 포커스 이동, 중앙 카드 클릭 시 상세 모달 열기
 * - 모바일(<=640px)에서는 좌측 날짜열을 숨기고 카드 헤더 인라인 날짜 칩으로 단순화
 */
const DEFAULT_PAST_DAYS = 14;
const PAST_STEP_DAYS = 30;

function shiftDateStr(dateStr, deltaDays) {
  const d = parseDateStr(dateStr);
  d.setDate(d.getDate() + deltaDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getOffsetTopWithin(el, ancestor) {
  let offset = 0;
  let cur = el;
  while (cur && cur !== ancestor) {
    offset += cur.offsetTop || 0;
    cur = cur.offsetParent;
  }
  return offset;
}

const SUPPORTS_NATIVE_SCROLL_TIMELINE =
  typeof window !== 'undefined' &&
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('(animation-timeline: view()) and (animation-range: entry)');

export default function ListView({
  events,
  gamesConfig,
  activeGames,
  onEventClick,
  jumpTodayTrigger,
}) {
  const containerRef = useRef(null);
  const stageRef = useRef(null);
  const searchInputRef = useRef(null);
  const rowRefsMap = useRef(new Map());
  const focusTimerRef = useRef(null);
  const todayPingTimerRef = useRef(null);
  const programmaticScrollRef = useRef({ targetKey: null, timer: null });
  const pendingPastScrollRef = useRef(null);
  const hasInitializedRef = useRef(false);
  const prevSearchRef = useRef('');
  const activeEventKeyRef = useRef(null);
  const wheelStateRef = useRef({ accum: 0, lastEventAt: 0, lastStepAt: 0 });
  const dragStateRef = useRef({
    down: false,
    active: false,
    startY: 0,
    lastY: 0,
    lastTime: 0,
    velocity: 0,
    inertiaRaf: 0,
  });
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef(null);

  // 탭 전환 후 복귀 시 초기 상태(14일)로 자연 복원되도록 비영구 로컬 상태로만 관리
  const [pastWindowDays, setPastWindowDays] = useState(DEFAULT_PAST_DAYS);
  const [searchQuery, setSearchQuery] = useState('');
  const [focusedDate, setFocusedDate] = useState(null);
  const [isTodayPing, setIsTodayPing] = useState(false);
  const [activeEventKey, setActiveEventKey] = useState(null);
  activeEventKeyRef.current = activeEventKey;

  const setRowRef = useCallback((key, el) => {
    if (el) {
      rowRefsMap.current.set(key, el);
    } else {
      rowRefsMap.current.delete(key);
    }
  }, []);

  const renderHighlightedTitle = (text, query) => {
    const q = query.trim();
    if (!q || !text) return text;
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    if (idx === -1) return text;
    return (
      <>
        {text.slice(0, idx)}
        <mark className="list-view__search-highlight">
          {text.slice(idx, idx + q.length)}
        </mark>
        {text.slice(idx + q.length)}
      </>
    );
  };

  const todayStr = useMemo(() => getTodayStrKST(), []);

  // 정렬, 게임 필터, 키워드 검색 통합 적용
  const sortedEvents = useMemo(() => {
    if (!events || events.length === 0) return [];

    const q = searchQuery.trim().toLowerCase();

    const filtered = events.filter((ev) => {
      if (activeGames && activeGames[ev.game] === false) return false;

      if (q) {
        const haystack = [
          ev.game,
          ev.version,
          ev.title,
          ev.detail,
          ev.location,
          ev.type,
          TYPE_DISPLAY_NAMES[ev.type] || ev.type,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });

    return [...filtered].sort((a, b) => {
      const dateA = a.date || '';
      const dateB = b.date || '';
      if (dateA !== dateB) return dateA.localeCompare(dateB);

      const timeA = a.time || '';
      const timeB = b.time || '';
      if (!timeA && timeB) return -1;
      if (timeA && !timeB) return 1;
      if (timeA && timeB) return timeA.localeCompare(timeB);

      const confA = a.is_fixed ? 0 : 1;
      const confB = b.is_fixed ? 0 : 1;
      return confA - confB;
    });
  }, [events, activeGames, searchQuery]);

  const pastCutoffStr = useMemo(
    () => shiftDateStr(todayStr, -pastWindowDays),
    [todayStr, pastWindowDays]
  );

  // 진행 중 일정(종료일 >= 오늘) + 최근 과거 범위(종료일 >= cutoff) 기본 노출,
  // 그보다 오래된 종료 일정은 '+30일' 버튼 클릭 시 점진 확장
  const { visibleEvents, hiddenPastCount } = useMemo(() => {
    const visible = [];
    let hiddenCount = 0;

    sortedEvents.forEach((ev) => {
      const startStr = ev.date || '';
      const endStr = ev.end_date || startStr;
      const isOngoingOrFuture = endStr >= todayStr;
      const isWithinPastWindow = endStr >= pastCutoffStr;

      if (isOngoingOrFuture || isWithinPastWindow) {
        visible.push(ev);
      } else {
        hiddenCount += 1;
      }
    });

    return { visibleEvents: visible, hiddenPastCount: hiddenCount };
  }, [sortedEvents, todayStr, pastCutoffStr]);

  const todayHasEvents = useMemo(() => {
    return visibleEvents.some((ev) => ev.date === todayStr);
  }, [visibleEvents, todayStr]);

  // TODAY 마커가 삽입된 타임라인 행 배열 생성 (최상단까지 모두 펼친 경우 1줄 서비스 개시 전 경계 표기)
  const rows = useMemo(() => {
    if (visibleEvents.length === 0) return [];

    const result = [];
    if (hiddenPastCount === 0 && !searchQuery.trim()) {
      result.push({ type: 'service-start-marker', key: 'service-start-marker' });
    }
    let todayMarkerInserted = false;
    let prevDate = null;

    for (let i = 0; i < visibleEvents.length; i++) {
      const ev = visibleEvents[i];
      const evDate = ev.date || '';

      if (!todayHasEvents && !todayMarkerInserted && evDate > todayStr) {
        result.push({ type: 'today-marker', key: 'today-marker' });
        todayMarkerInserted = true;
      }

      const isDuplicateDate = evDate === prevDate;
      result.push({
        type: 'event',
        key: ev.id || `${ev.game}-${ev.type}-${evDate}-${i}`,
        event: ev,
        isDuplicateDate,
        isToday: evDate === todayStr,
      });
      prevDate = evDate;
    }

    if (!todayHasEvents && !todayMarkerInserted) {
      result.push({ type: 'today-marker', key: 'today-marker-end' });
    }

    return result;
  }, [visibleEvents, todayStr, todayHasEvents, hiddenPastCount, searchQuery]);

  const eventRows = useMemo(
    () => rows.filter((r) => r.type === 'event'),
    [rows]
  );

  const isScrollableStage = eventRows.length > 1;

  const defaultFocusKey = useMemo(() => {
    if (eventRows.length === 0) return null;
    const todayMatch = eventRows.find((r) => r.isToday);
    if (todayMatch) return todayMatch.key;
    const upcomingMatch = eventRows.find((r) => (r.event?.date || '') > todayStr);
    if (upcomingMatch) return upcomingMatch.key;
    return eventRows[eventRows.length - 1]?.key || null;
  }, [eventRows, todayStr]);

  const activeEventIndex = useMemo(
    () => eventRows.findIndex((r) => r.key === activeEventKey),
    [eventRows, activeEventKey]
  );

  const clearProgrammaticLock = useCallback(() => {
    if (programmaticScrollRef.current.timer) {
      clearTimeout(programmaticScrollRef.current.timer);
      programmaticScrollRef.current.timer = null;
    }
    programmaticScrollRef.current.targetKey = null;
  }, []);

  const cancelInertia = useCallback(() => {
    const drag = dragStateRef.current;
    if (drag.inertiaRaf) {
      cancelAnimationFrame(drag.inertiaRaf);
      drag.inertiaRaf = 0;
    }
    drag.velocity = 0;
    if (stageRef.current) {
      stageRef.current.classList.remove('list-view__stage--dragging');
    }
  }, []);

  const centerRowByKey = useCallback(
    (rowKey, behavior = 'smooth', lockActive = true) => {
      const stage = stageRef.current;
      const rowEl = rowKey ? rowRefsMap.current.get(rowKey) : null;
      if (!stage || !rowEl) return;

      cancelInertia();

      const rowTop = getOffsetTopWithin(rowEl, stage);
      const targetTop = rowTop + rowEl.offsetHeight / 2 - stage.clientHeight / 2;
      const maxTop = Math.max(0, stage.scrollHeight - stage.clientHeight);
      const clamped = Math.max(0, Math.min(maxTop, targetTop));

      if (lockActive) {
        setActiveEventKey(rowKey);
        clearProgrammaticLock();
        if (behavior === 'smooth') {
          programmaticScrollRef.current.targetKey = rowKey;
          programmaticScrollRef.current.timer = setTimeout(() => {
            programmaticScrollRef.current.targetKey = null;
            programmaticScrollRef.current.timer = null;
          }, 480);
        }
      }

      if (behavior === 'auto') {
        stage.scrollTop = clamped;
      } else {
        stage.scrollTo({ top: clamped, behavior });
      }
    },
    [clearProgrammaticLock, cancelInertia]
  );

  // 1. 최초 진입 시 TODAY(또는 가장 임박한 일정)를 스테이지 정중앙에 즉시(무점프) 배치
  useLayoutEffect(() => {
    if (!hasInitializedRef.current && eventRows.length > 0 && defaultFocusKey) {
      centerRowByKey(defaultFocusKey, 'auto', true);
      hasInitializedRef.current = true;
    }
  }, [eventRows.length, defaultFocusKey, centerRowByKey]);

  // 2. '이전 30일 일정 더 보기' 클릭 시 현재 보던 위치 유지 (상단 추가 높이만큼 스크롤 보정)
  useLayoutEffect(() => {
    const pending = pendingPastScrollRef.current;
    const stage = stageRef.current;
    if (pending && stage) {
      const delta = stage.scrollHeight - pending.prevScrollHeight;
      stage.scrollTop = pending.prevScrollTop + delta;
      pendingPastScrollRef.current = null;
    }
  }, [pastWindowDays, rows.length]);

  // 3. 검색어·필터 변경 시 포커스 동기화
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const prevTrimmed = prevSearchRef.current;

    if (trimmed && trimmed !== prevTrimmed && eventRows.length > 0) {
      centerRowByKey(eventRows[0].key, 'auto', true);
    } else if (!trimmed && prevTrimmed && defaultFocusKey) {
      centerRowByKey(defaultFocusKey, 'smooth', true);
    } else if (
      eventRows.length > 0 &&
      (!activeEventKey || !eventRows.some((r) => r.key === activeEventKey))
    ) {
      if (defaultFocusKey) {
        centerRowByKey(defaultFocusKey, 'auto', true);
      }
    } else if (eventRows.length === 0 && activeEventKey !== null) {
      setActiveEventKey(null);
    }

    prevSearchRef.current = trimmed;
  }, [rows, eventRows, searchQuery, activeEventKey, defaultFocusKey, centerRowByKey]);

  // 4. 헤더 [오늘] 버튼 클릭 시에만 부드럽게 TODAY / 임박 일정으로 중앙 이동 + 핑 하이라이트
  useEffect(() => {
    if (!jumpTodayTrigger) return;
    if (!defaultFocusKey) return;

    centerRowByKey(defaultFocusKey, 'smooth', true);
    setIsTodayPing(false);
    const rafId = requestAnimationFrame(() => setIsTodayPing(true));
    if (todayPingTimerRef.current) clearTimeout(todayPingTimerRef.current);
    todayPingTimerRef.current = setTimeout(() => setIsTodayPing(false), 780);

    return () => cancelAnimationFrame(rafId);
  }, [jumpTodayTrigger, defaultFocusKey, centerRowByKey]);

  // 5. 스테이지 스크롤/리사이즈에 따른 중앙 포커스 인덱스 추적 + 미지원 브라우저 폴백
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;

    let rafId = 0;

    const syncStageFocus = () => {
      rafId = 0;
      const curStage = stageRef.current;
      if (!curStage || eventRows.length === 0) return;

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const shouldComputeFallback =
        !SUPPORTS_NATIVE_SCROLL_TIMELINE && !prefersReducedMotion;

      const centerY = curStage.scrollTop + curStage.clientHeight / 2;
      let closestKey = null;
      let minDist = Infinity;

      for (let i = 0; i < eventRows.length; i++) {
        const key = eventRows[i].key;
        const rowEl = rowRefsMap.current.get(key);
        if (!rowEl) continue;

        const rowTop = getOffsetTopWithin(rowEl, curStage);
        const rowCenter = rowTop + rowEl.offsetHeight / 2;
        const dist = Math.abs(rowCenter - centerY);

        if (dist < minDist) {
          minDist = dist;
          closestKey = key;
        }

        if (shouldComputeFallback) {
          if (isScrollableStage) {
            const norm = Math.min(
              2.2,
              dist / Math.max(88, rowEl.offsetHeight + 10)
            );
            const scale = Math.max(0.84, 1 - norm * 0.068).toFixed(3);
            const opacity = Math.max(0.28, 1 - norm * 0.32).toFixed(3);
            rowEl.style.setProperty('--cf-fallback-scale', scale);
            rowEl.style.setProperty('--cf-fallback-opacity', opacity);
          } else {
            rowEl.style.removeProperty('--cf-fallback-scale');
            rowEl.style.removeProperty('--cf-fallback-opacity');
          }
        } else {
          rowEl.style.removeProperty('--cf-fallback-scale');
          rowEl.style.removeProperty('--cf-fallback-opacity');
        }
      }

      if (!programmaticScrollRef.current.targetKey && closestKey) {
        setActiveEventKey((prev) => (prev === closestKey ? prev : closestKey));
      }
    };

    const scheduleSync = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(syncStageFocus);
      }
    };

    const handleUserInterrupt = () => {
      cancelInertia();
      clearProgrammaticLock();
    };

    const findClosestEventKey = (curStage) => {
      const centerY = curStage.scrollTop + curStage.clientHeight / 2;
      let closestKey = null;
      let minDist = Infinity;
      for (let i = 0; i < eventRows.length; i++) {
        const key = eventRows[i].key;
        const rowEl = rowRefsMap.current.get(key);
        if (!rowEl) continue;
        const rowTop = getOffsetTopWithin(rowEl, curStage);
        const rowCenter = rowTop + rowEl.offsetHeight / 2;
        const dist = Math.abs(rowCenter - centerY);
        if (dist < minDist) {
          minDist = dist;
          closestKey = key;
        }
      }
      return closestKey;
    };

    const finishDragAndSettle = () => {
      const curStage = stageRef.current;
      if (!curStage) return;
      curStage.classList.remove('list-view__stage--dragging');
      const closestKey = findClosestEventKey(curStage);
      if (closestKey) {
        centerRowByKey(closestKey, 'smooth', true);
      }
    };

    const handleMouseMove = (e) => {
      const drag = dragStateRef.current;
      const curStage = stageRef.current;
      if (!drag.down || !curStage) return;

      if (!drag.active) {
        if (Math.abs(e.clientY - drag.startY) < 6) return;
        drag.active = true;
        suppressClickRef.current = true;
        curStage.classList.add('list-view__stage--dragging');
        drag.lastY = e.clientY;
        drag.lastTime = performance.now();
      }

      e.preventDefault();
      const now = performance.now();
      const dy = e.clientY - drag.lastY;
      const dt = Math.max(4, now - drag.lastTime);
      curStage.scrollTop -= dy;

      const instantVel = -dy / dt;
      drag.velocity = drag.velocity * 0.42 + instantVel * 0.58;
      drag.lastY = e.clientY;
      drag.lastTime = now;
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);

      const drag = dragStateRef.current;
      if (!drag.down) return;
      const wasActive = drag.active;
      drag.down = false;
      drag.active = false;
      if (!wasActive) return;

      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
      }
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickRef.current = false;
        suppressClickTimerRef.current = null;
      }, 80);

      const curStage = stageRef.current;
      if (!curStage) return;

      const pauseMs = performance.now() - drag.lastTime;
      if (pauseMs > 90 || Math.abs(drag.velocity) <= 0.08) {
        drag.velocity = 0;
        finishDragAndSettle();
        return;
      }

      let vel = Math.max(-3.6, Math.min(3.6, drag.velocity));
      let prevTime = performance.now();

      const stepInertia = () => {
        const s = stageRef.current;
        if (!s) {
          drag.inertiaRaf = 0;
          return;
        }
        const now = performance.now();
        const dt = Math.min(32, Math.max(4, now - prevTime));
        prevTime = now;

        const maxScroll = Math.max(0, s.scrollHeight - s.clientHeight);
        const nextTop = s.scrollTop + vel * dt;
        s.scrollTop = Math.max(0, Math.min(maxScroll, nextTop));
        vel *= Math.pow(0.925, dt / 16);

        if (Math.abs(vel) < 0.035 || nextTop <= 0 || nextTop >= maxScroll) {
          drag.inertiaRaf = 0;
          drag.velocity = 0;
          finishDragAndSettle();
          return;
        }
        drag.inertiaRaf = requestAnimationFrame(stepInertia);
      };

      drag.inertiaRaf = requestAnimationFrame(stepInertia);
    };

    const handleMouseDown = (e) => {
      if (e.button !== 0 || !isScrollableStage || eventRows.length <= 1) return;
      const target = e.target;
      if (
        target?.closest &&
        target.closest('input, textarea, select, button.list-view__step-btn')
      ) {
        return;
      }
      const rect = stage.getBoundingClientRect();
      if (e.clientX >= rect.left + stage.clientWidth) return;

      cancelInertia();
      clearProgrammaticLock();

      const drag = dragStateRef.current;
      drag.down = true;
      drag.active = false;
      drag.startY = e.clientY;
      drag.lastY = e.clientY;
      drag.lastTime = performance.now();
      drag.velocity = 0;

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    };

    const handleStageClickCapture = (e) => {
      if (suppressClickRef.current) {
        e.preventDefault();
        e.stopPropagation();
        suppressClickRef.current = false;
      }
    };

    const handleStageWheel = (e) => {
      if (!isScrollableStage || eventRows.length <= 1) return;
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;

      const dy =
        e.deltaMode === 1
          ? e.deltaY * 32
          : e.deltaMode === 2
            ? e.deltaY * stage.clientHeight
            : e.deltaY;
      if (dy === 0) return;

      cancelInertia();

      const curKey = programmaticScrollRef.current.targetKey || activeEventKeyRef.current;
      const foundIdx = eventRows.findIndex((r) => r.key === curKey);
      const curIdx = foundIdx === -1 ? 0 : foundIdx;
      const dir = dy > 0 ? 1 : -1;

      if ((dir > 0 && curIdx >= eventRows.length - 1) || (dir < 0 && curIdx <= 0)) {
        wheelStateRef.current.accum = 0;
        return;
      }

      e.preventDefault();

      const now = performance.now();
      const ws = wheelStateRef.current;
      const isDiscreteNotch = e.deltaMode === 1 || Math.abs(dy) >= 48;

      if (isDiscreteNotch) {
        if (now - ws.lastStepAt < 95) return;
        ws.accum = 0;
        ws.lastStepAt = now;
        ws.lastEventAt = now;
        const nextIdx = Math.max(0, Math.min(eventRows.length - 1, curIdx + dir));
        centerRowByKey(eventRows[nextIdx].key, 'smooth', true);
      } else {
        if (now - ws.lastEventAt > 180 || (ws.accum !== 0 && Math.sign(ws.accum) !== dir)) {
          ws.accum = 0;
        }
        ws.lastEventAt = now;
        if (now - ws.lastStepAt < 130) return;
        ws.accum += dy;
        if (Math.abs(ws.accum) >= 55) {
          ws.accum = 0;
          ws.lastStepAt = now;
          const nextIdx = Math.max(0, Math.min(eventRows.length - 1, curIdx + dir));
          centerRowByKey(eventRows[nextIdx].key, 'smooth', true);
        }
      }
    };

    syncStageFocus();

    stage.addEventListener('scroll', scheduleSync, { passive: true });
    stage.addEventListener('wheel', handleStageWheel, { passive: false });
    stage.addEventListener('mousedown', handleMouseDown);
    stage.addEventListener('click', handleStageClickCapture, true);
    stage.addEventListener('touchstart', handleUserInterrupt, { passive: true });

    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleSync);
      resizeObserver.observe(stage);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      wheelStateRef.current.accum = 0;
      dragStateRef.current.down = false;
      dragStateRef.current.active = false;
      cancelInertia();
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      stage.removeEventListener('scroll', scheduleSync);
      stage.removeEventListener('wheel', handleStageWheel);
      stage.removeEventListener('mousedown', handleMouseDown);
      stage.removeEventListener('click', handleStageClickCapture, true);
      stage.removeEventListener('touchstart', handleUserInterrupt);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [eventRows, isScrollableStage, clearProgrammaticLock, centerRowByKey, cancelInertia]);

  // '/' 단축키로 검색창 즉시 포커스 (모달이 열려 있거나 입력 중일 때는 무시)
  useEffect(() => {
    const handleSlashShortcut = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('.modal-overlay')) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
        return;
      }
      if (searchInputRef.current) {
        e.preventDefault();
        searchInputRef.current.focus();
      }
    };
    window.addEventListener('keydown', handleSlashShortcut);
    return () => window.removeEventListener('keydown', handleSlashShortcut);
  }, []);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
      }
      if (todayPingTimerRef.current) {
        clearTimeout(todayPingTimerRef.current);
      }
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
      }
      cancelInertia();
      clearProgrammaticLock();
    };
  }, [clearProgrammaticLock, cancelInertia]);

  function handleExpandPast() {
    if (stageRef.current) {
      pendingPastScrollRef.current = {
        prevScrollHeight: stageRef.current.scrollHeight,
        prevScrollTop: stageRef.current.scrollTop,
      };
    }
    setPastWindowDays((prev) => prev + PAST_STEP_DAYS);
  }

  function handleResetPast() {
    pendingPastScrollRef.current = null;
    setPastWindowDays(DEFAULT_PAST_DAYS);
  }

  function handleDateAnchorClick(dateStr) {
    if (!dateStr) return;
    const targetRow = eventRows.find((r) => r.event?.date === dateStr);
    if (targetRow) {
      centerRowByKey(targetRow.key, 'smooth', true);
    }
    setFocusedDate(dateStr);
    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current);
    }
    focusTimerRef.current = setTimeout(() => {
      setFocusedDate(null);
    }, 1450);
  }

  function handleCardClick(row, displayTypeName) {
    if (row.key === activeEventKey || eventRows.length <= 1) {
      if (onEventClick) {
        onEventClick(row.event, displayTypeName, 'list');
      }
      return;
    }
    centerRowByKey(row.key, 'smooth', true);
  }

  function handleStep(delta) {
    if (eventRows.length === 0) return;
    const curKey = programmaticScrollRef.current.targetKey || activeEventKey;
    const foundIdx = eventRows.findIndex((r) => r.key === curKey);
    const baseIdx = foundIdx === -1 ? (activeEventIndex === -1 ? 0 : activeEventIndex) : foundIdx;
    const nextIdx = Math.max(0, Math.min(eventRows.length - 1, baseIdx + delta));
    const nextRow = eventRows[nextIdx];
    if (nextRow) {
      centerRowByKey(nextRow.key, 'smooth', true);
    }
  }

  function handleStageKeyDown(e) {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (eventRows.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      handleStep(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      handleStep(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      centerRowByKey(eventRows[0].key, 'smooth', true);
    } else if (e.key === 'End') {
      e.preventDefault();
      centerRowByKey(eventRows[eventRows.length - 1].key, 'smooth', true);
    }
  }

  function getDateParts(dateStr) {
    if (!dateStr) return { shortDate: '', weekday: '' };
    const d = parseDateStr(dateStr);
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const weekday = getKoreanDayName(d.getDay());
    return {
      shortDate: `${m}/${day}`,
      weekday,
    };
  }

  function formatTime(timeStr) {
    if (!timeStr) return null;
    const parts = timeStr.split(':');
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}`;
    }
    return timeStr;
  }

  function getImageSrc(event) {
    if (event.custom_img) {
      return `./assets/${event.custom_img}`;
    }
    const gameConf = gamesConfig && gamesConfig[event.game];
    return gameConf?.defaultImg || null;
  }

  function getGameTheme(gameName) {
    const gameConf = gamesConfig && gamesConfig[gameName];
    return (
      gameConf?.theme || {
        color: '#6ee7b7',
        textOnBar: '#07090f',
      }
    );
  }

  function getDisplayTypeName(type) {
    return TYPE_DISPLAY_NAMES[type] || type || '';
  }

  return (
    <div className="list-view" ref={containerRef}>
      <div className="list-view__stage-shell">
        {/* 상단 통합 컨트롤 헤더: 지난 일정 확장 + 검색창 + 커버플로우 스텝 네비게이션 */}
        <div className="list-view__top-controls">
          <div className="list-view__top-left">
            {hiddenPastCount > 0 && (
              <button
                type="button"
                className={`list-view__past-btn ${pastWindowDays > DEFAULT_PAST_DAYS ? 'is-open' : ''}`}
                onClick={handleExpandPast}
              >
                <History size={13} />
                <span>{`이전 ${PAST_STEP_DAYS}일 일정 더 보기 (${hiddenPastCount}건)`}</span>
                <ChevronDown size={13} />
              </button>
            )}
            {pastWindowDays > DEFAULT_PAST_DAYS && (
              <button
                type="button"
                className="list-view__past-reset-btn"
                onClick={handleResetPast}
                title={`기본 범위(최근 ${DEFAULT_PAST_DAYS}일)로 되돌리기`}
              >
                <RotateCcw size={12} />
                <span>기본 범위로</span>
              </button>
            )}
            {hiddenPastCount === 0 && pastWindowDays === DEFAULT_PAST_DAYS && (
              <span className="list-view__stage-hint">
                휠 1칸 이동 · 드래그 빠른 탐색 · 재클릭 상세 보기
              </span>
            )}
          </div>

          <div className="list-view__top-right">
            <div className="list-view__search-box">
              <Search size={13} className="list-view__search-icon" />
              <input
                ref={searchInputRef}
                type="text"
                className="list-view__search-input"
                placeholder="캐릭터, 버전, 일정명 검색... ( / )"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && searchQuery) {
                    e.stopPropagation();
                    setSearchQuery('');
                  }
                }}
                aria-label="일정 검색"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="list-view__search-clear"
                  onClick={() => setSearchQuery('')}
                  aria-label="검색어 지우기"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {eventRows.length > 0 && (
              <div className="list-view__stepper" aria-label="일정 위아래 이동">
                <button
                  type="button"
                  className="list-view__step-btn"
                  onClick={() => handleStep(-1)}
                  disabled={activeEventIndex <= 0}
                  aria-label="이전 일정으로 이동"
                  title="이전 일정 (↑)"
                >
                  <ChevronUp size={14} />
                </button>
                <span className="list-view__step-counter" aria-live="polite">
                  {`${Math.max(1, activeEventIndex + 1)} / ${eventRows.length}`}
                </span>
                <button
                  type="button"
                  className="list-view__step-btn"
                  onClick={() => handleStep(1)}
                  disabled={activeEventIndex === -1 || activeEventIndex >= eventRows.length - 1}
                  aria-label="다음 일정으로 이동"
                  title="다음 일정 (↓)"
                >
                  <ChevronDown size={14} />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 타임라인 커버플로우 스테이지 */}
        {rows.length === 0 ? (
          <div className="list-view__empty">
            <div className="list-view__empty-icon">📅</div>
            <div className="list-view__empty-text">표시할 일정이 없습니다</div>
          </div>
        ) : (
          <div className="list-view__stage-wrap">
            {isScrollableStage && (
              <>
                <div className="list-view__stage-fade list-view__stage-fade--top" aria-hidden="true" />
                <div className="list-view__stage-fade list-view__stage-fade--bottom" aria-hidden="true" />
              </>
            )}

            <div
              ref={stageRef}
              className={`list-view__stage ${
                isScrollableStage ? 'list-view__stage--scrollable' : 'list-view__stage--single'
              }`}
              tabIndex={0}
              role="region"
              aria-label="일정 타임라인 커버플로우"
              onKeyDown={handleStageKeyDown}
            >
              <div className="list-view__timeline">
                {rows.map((row, idx) => {
                  if (row.type === 'service-start-marker') {
                    return (
                      <div
                        key={row.key || 'service-start-marker'}
                        className="list-view__service-start"
                      >
                        <div className="list-view__service-start-left">
                          <div className="list-view__left-inner">
                            <div className="list-view__service-start-dot" />
                          </div>
                        </div>
                        <div className="list-view__service-start-right">
                          <div className="list-view__cf-marker">
                            <div className="list-view__service-start-bar">
                              <span className="list-view__service-start-date">~ 2026.04.16</span>
                              <span className="list-view__service-start-label">서비스 개시 전</span>
                              <div className="list-view__service-start-line" />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  if (row.type === 'today-marker') {
                    return (
                      <div
                        key={row.key || `today-marker-${idx}`}
                        className="list-view__today-marker scroll-target-today"
                      >
                        <div className="list-view__today-marker-left">
                          <div className="list-view__left-inner">
                            <div className="list-view__today-marker-dot" />
                          </div>
                        </div>
                        <div className="list-view__today-marker-right">
                          <div className="list-view__cf-marker">
                            <div
                              className={`list-view__today-marker-card${
                                isTodayPing ? ' list-view__today-marker-card--ping' : ''
                              }`}
                            >
                              <span className="list-view__today-marker-label">TODAY</span>
                              <span className="list-view__today-marker-date">
                                {formatDisplayDate(todayStr, true)}
                              </span>
                              <div className="list-view__today-marker-line" />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  const { event, isDuplicateDate, isToday } = row;
                  const displayTypeName = getDisplayTypeName(event.type);
                  const typeModifier = TYPE_BADGE_MODIFIERS[event.type] || 'update';
                  const imgSrc = getImageSrc(event);
                  const gameTheme = getGameTheme(event.game);
                  const hasWarning = hasScheduleWarning(event);
                  const warningInfo = hasWarning
                    ? extractWarningSummary(event.details || event.detail, event.warning_note, 90)
                    : null;
                  const cleanDetail = getCleanSummaryText(event.details || event.detail, 130);
                  const statusPill = getCardStatusPill(event, todayStr);
                  const versionLabel = formatEventVersion(event.version);
                  const { shortDate, weekday } = getDateParts(event.date);
                  const formattedTime = formatTime(event.time);
                  const isDateFocused = focusedDate === event.date;
                  const isCfActive = row.key === activeEventKey || eventRows.length <= 1;
                  const isPingTarget = isTodayPing && row.key === defaultFocusKey;

                  return (
                    <div
                      key={row.key || `${event.game}-${event.type}-${event.date}-${idx}`}
                      ref={(el) => setRowRef(row.key, el)}
                      data-date={event.date || ''}
                      className={[
                        'list-view__row',
                        isToday ? 'list-view__row--today scroll-target-today' : '',
                        isPingTarget ? 'list-view__row--today-ping' : '',
                        isDateFocused ? 'list-view__row--date-focused' : '',
                        isCfActive ? 'list-view__row--cf-active' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{
                        '--row-idx': Math.min(idx, 12),
                        '--row-game-color': gameTheme.color || '#6ee7b7',
                      }}
                    >
                      {/* 좌측 타임라인 축 (데스크톱/태블릿 전용 — 모바일에서는 CSS로 숨김) */}
                      <div className="list-view__left">
                        <div className="list-view__left-inner">
                          {!isDuplicateDate ? (
                            <>
                              <button
                                type="button"
                                className={`list-view__date-chip ${
                                  isToday ? 'list-view__date-chip--today' : ''
                                }`}
                                onClick={() => handleDateAnchorClick(event.date)}
                                aria-label={`${shortDate} (${weekday}) 일정 중앙으로 이동`}
                                title="클릭 시 해당 날짜 일정을 스테이지 중앙으로 이동"
                              >
                                <span className="list-view__date-num">{shortDate}</span>
                                <span className="list-view__date-sub">
                                  <span className="list-view__date-weekday">{weekday}</span>
                                  {formattedTime && (
                                    <>
                                      <span className="list-view__date-sep" aria-hidden="true">·</span>
                                      <span className="list-view__date-time">{formattedTime}</span>
                                    </>
                                  )}
                                </span>
                              </button>
                              <div
                                className="list-view__dot"
                                style={
                                  !isToday
                                    ? { borderColor: gameTheme.color || '#6ee7b7' }
                                    : undefined
                                }
                              />
                            </>
                          ) : (
                            <button
                              type="button"
                              className="list-view__subnode-btn"
                              onClick={() => handleDateAnchorClick(event.date)}
                              aria-label={`${shortDate} (${weekday}) 첫 일정 중앙으로 이동`}
                              title="클릭 시 해당 날짜 첫 일정을 스테이지 중앙으로 이동"
                            >
                              {formattedTime && (
                                <span className="list-view__time-chip">{formattedTime}</span>
                              )}
                              <span
                                className={`list-view__dot list-view__dot--sub ${
                                  isToday ? 'list-view__dot--today' : ''
                                }`}
                                style={
                                  !isToday
                                    ? { borderColor: gameTheme.color || '#6ee7b7' }
                                    : undefined
                                }
                              />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* 우측 그라데이션 마스크 일러스트 카드 + 커버플로우 스케일 래퍼 */}
                      <div className="list-view__right">
                        <div className="list-view__cf-card">
                          <div
                            className={[
                              'list-view__card',
                              isToday ? 'list-view__card--today' : '',
                              event.type === '공식방송' ? 'list-view__card--stream' : '',
                              event.type === '오프라인이벤트' ? 'list-view__card--offline' : '',
                              hasWarning ? 'list-view__card--warning' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            onClick={() => handleCardClick(row, displayTypeName)}
                            role="button"
                            tabIndex={0}
                            aria-label={
                              isCfActive
                                ? `${cleanEventDisplayTitle(event.title, event.game) || displayTypeName} 상세 정보 열기`
                                : `${cleanEventDisplayTitle(event.title, event.game) || displayTypeName} 중앙으로 이동`
                            }
                            title={
                              isCfActive
                                ? '클릭하여 상세 정보 보기'
                                : '클릭하여 중앙으로 포커스 이동'
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleCardClick(row, displayTypeName);
                              }
                            }}
                          >
                            {/* 우측 48% 영역 배경 일러스트 + 좌측 방향 그라데이션 마스크 */}
                            {imgSrc && (
                              <div className="list-view__card-bg-wrap">
                                <img
                                  className="list-view__card-bg-img"
                                  src={imgSrc}
                                  alt=""
                                  style={event.img_pos ? { '--img-pos': event.img_pos } : undefined}
                                  loading="lazy"
                                />
                                <div className="list-view__card-bg-mask" />
                                {gamesConfig?.[event.game]?.copyright && (
                                  <span className="list-view__card-copyright">
                                    {gamesConfig[event.game].copyright}
                                  </span>
                                )}
                              </div>
                            )}

                            {/* 좌측 전면 텍스트 정보판 */}
                            <div className="list-view__card-content">
                              <div className="list-view__card-header">
                                {/* 모바일 전용 인라인 날짜 칩 (<=640px 에서만 표시) */}
                                <span
                                  className={`list-view__mobile-date-pill${
                                    isToday ? ' list-view__mobile-date-pill--today' : ''
                                  }`}
                                >
                                  <span>{shortDate}</span>
                                  <span className="list-view__mobile-date-day">({weekday})</span>
                                  {formattedTime && (
                                    <span className="list-view__mobile-date-time">
                                      {formattedTime}
                                    </span>
                                  )}
                                </span>

                                <span
                                  className="list-view__game-badge"
                                  style={{
                                    background: gameTheme.color || '#6366f1',
                                    color: '#0f172a',
                                  }}
                                >
                                  {event.game}
                                </span>

                                {versionLabel && (
                                  <span className="list-view__version">{versionLabel}</span>
                                )}

                                {displayTypeName && (
                                  <span
                                    className={`list-view__type-badge list-view__type-badge--${typeModifier}`}
                                  >
                                    {displayTypeName}
                                  </span>
                                )}

                                {!event.is_fixed && (
                                  <span className="list-view__status-badge list-view__status-badge--predicted">
                                    예상
                                  </span>
                                )}

                                {hasWarning && (
                                  <span
                                    className="list-view__warning-badge"
                                    title={warningInfo?.text || '일정 변동 주의'}
                                  >
                                    <AlertTriangle size={11} strokeWidth={2.5} aria-hidden="true" />
                                    <span>일정 주의</span>
                                  </span>
                                )}

                                {statusPill && (
                                  <span
                                    className={`list-view__dday-pill list-view__dday-pill--${statusPill.variant}`}
                                  >
                                    {statusPill.label}
                                  </span>
                                )}
                              </div>

                              <div className="list-view__card-body-text">
                                <div className="list-view__title">
                                  {renderHighlightedTitle(
                                    cleanEventDisplayTitle(event.title, event.game) || displayTypeName,
                                    searchQuery
                                  )}
                                </div>
                                {(event.type === '오프라인이벤트' || event.type === '행사') &&
                                  event.location && (
                                    <div className="list-view__offline-location">
                                      <span>📍 {event.location}</span>
                                    </div>
                                  )}
                                {cleanDetail && (
                                  <div className="list-view__detail">{cleanDetail}</div>
                                )}
                              </div>
                            </div>

                            <span className="list-view__card-focus-cue" aria-hidden="true">
                              상세 보기 ↗
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
