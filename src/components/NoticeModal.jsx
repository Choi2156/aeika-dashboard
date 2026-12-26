import { useState, useEffect, useMemo, memo } from 'react';
import { X, Megaphone, Calendar, ExternalLink, ChevronRight } from 'lucide-react';
import NoticeCategoryBadge from './NoticeCategoryBadge';
import ModalShell from './common/ModalShell';
import { cleanEventDisplayTitle } from '../utils/eventTextParser';
import {
  getRelatedEventsForNotice,
  getShortGameLabel,
  formatRelatedEventTag,
  formatRelatedEventPeriod,
} from '../utils/noticeEventLink';
import '../styles/NoticeModal.css';

function renderNoticeLine(rawLine, idx) {
  const trimmed = (rawLine || '').trim();
  if (!trimmed) {
    return <div key={idx} className="notice-body-spacer" aria-hidden="true" />;
  }
  if (trimmed.startsWith('■')) {
    return (
      <h4 key={idx} className="notice-body-heading">
        {trimmed.replace(/^■\s*/, '')}
      </h4>
    );
  }
  if (/^\d+\.\s+/.test(trimmed)) {
    return (
      <div key={idx} className="notice-body-subhead">
        {trimmed}
      </div>
    );
  }
  if (/^[•-]\s+/.test(trimmed)) {
    return (
      <div key={idx} className="notice-body-bullet">
        <span className="notice-body-bullet__dot" aria-hidden="true">
          •
        </span>
        <span>{trimmed.replace(/^[•-]\s+/, '')}</span>
      </div>
    );
  }
  return <p key={idx}>{trimmed}</p>;
}

function NoticeModal({
  isOpen,
  onClose,
  notices = [],
  selectedNotice = null,
  events = [],
  gamesConfig = {},
  onSelectEvent,
}) {
  const [activeNoticeId, setActiveNoticeId] = useState(null);

  useEffect(() => {
    if (isOpen && notices.length > 0) {
      if (selectedNotice && selectedNotice.id) {
        setActiveNoticeId(selectedNotice.id);
      } else {
        setActiveNoticeId(notices[0].id);
      }
    }
  }, [isOpen, selectedNotice, notices]);

  const currentActive = notices.find((n) => n.id === activeNoticeId) || notices[0];

  const relatedEvents = useMemo(
    () => getRelatedEventsForNotice(currentActive, events),
    [currentActive, events]
  );

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      modalKey="notice"
      overlayClassName="notice-modal-overlay"
      visibleClassName="notice-modal-overlay--visible"
      dialogClassName="notice-modal-container"
    >
      {({ requestClose }) => (
        <>
          <div className="notice-modal-header">
            <div className="notice-modal-header__title-group">
              <Megaphone size={17} className="notice-modal-header__icon" />
              <h2 className="notice-modal-header__title">공지사항</h2>
            </div>
            <button
              className="notice-modal-close-btn"
              onClick={requestClose}
              aria-label="닫기"
            >
              <X size={18} />
            </button>
          </div>

          <div className="notice-modal-body">
            <aside className="notice-modal-sidebar">
              <div className="notice-modal-sidebar__header">
                <span>전체 공지 ({notices.length})</span>
              </div>
              <ul className="notice-modal-list">
                {notices.map((item) => {
                  const isActive = item.id === currentActive?.id;
                  return (
                    <li
                      key={item.id}
                      className={`notice-modal-list__item ${
                        isActive ? 'notice-modal-list__item--active' : ''
                      }`}
                      onClick={() => setActiveNoticeId(item.id)}
                    >
                      <div className="notice-modal-list__item-header">
                        <NoticeCategoryBadge
                          category={item.category}
                          isImportant={item.is_important}
                        />
                        <span className="notice-modal-list__item-date">{item.date}</span>
                      </div>
                      <p className="notice-modal-list__item-title">{item.title}</p>
                      <ChevronRight size={14} className="notice-modal-list__item-arrow" />
                    </li>
                  );
                })}
              </ul>
            </aside>

            <main className="notice-modal-detail">
              {currentActive ? (
                <article className="notice-detail-content">
                  <header className="notice-detail-content__header">
                    <div className="notice-detail-content__meta">
                      <NoticeCategoryBadge
                        category={currentActive.category}
                        isImportant={currentActive.is_important}
                      />
                      <span className="notice-detail-content__date">
                        <Calendar size={13} />
                        {currentActive.date}
                      </span>
                    </div>
                    <h3 className="notice-detail-content__title">{currentActive.title}</h3>
                  </header>

                  <div className="notice-detail-content__divider" />

                  {currentActive.image && (
                    <div className="notice-detail-content__image-wrapper">
                      <img
                        src={
                          currentActive.image.startsWith('http')
                            ? currentActive.image
                            : `./assets/${currentActive.image}`
                        }
                        alt={currentActive.title}
                        className="notice-detail-content__image"
                      />
                    </div>
                  )}

                  <div className="notice-detail-content__body">
                    {(currentActive.content || '')
                      .split('\n')
                      .map((line, idx) => renderNoticeLine(line, idx))}
                  </div>

                  {relatedEvents.length > 0 && onSelectEvent && (
                    <section className="notice-related-events" aria-label="관련 일정">
                      <div className="notice-related-events__header">
                        <Calendar size={13} aria-hidden="true" />
                        <span>관련 일정 ({relatedEvents.length})</span>
                      </div>
                      <div className="notice-related-events__grid">
                        {relatedEvents.map((ev) => {
                          const gConfig = gamesConfig?.[ev.game] || {};
                          const dotColor = gConfig?.theme?.color || '#38bdf8';
                          const shortGame = getShortGameLabel(ev.game);
                          const tag = formatRelatedEventTag(ev);
                          const period = formatRelatedEventPeriod(ev);
                          const isPredicted = !(ev.is_fixed === true || ev.is_fixed === 'true');
                          const displayTitle = cleanEventDisplayTitle(ev.title, ev.game) || ev.title;

                          return (
                            <button
                              key={ev.id}
                              type="button"
                              className="notice-related-event-card"
                              onClick={() => onSelectEvent(ev)}
                            >
                              <div className="notice-related-event-card__top">
                                <span
                                  className="notice-related-event-card__dot"
                                  style={{ backgroundColor: dotColor }}
                                  aria-hidden="true"
                                />
                                <span className="notice-related-event-card__meta">
                                  {tag ? `${shortGame} · ${tag}` : shortGame}
                                </span>
                                {isPredicted && (
                                  <span className="notice-related-event-card__pred">예상</span>
                                )}
                                <ChevronRight
                                  size={13}
                                  className="notice-related-event-card__arrow"
                                  aria-hidden="true"
                                />
                              </div>
                              <div className="notice-related-event-card__title">{displayTitle}</div>
                              {period && (
                                <div className="notice-related-event-card__date">{period}</div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {currentActive.link && (
                    <div className="notice-detail-content__link-box">
                      <a
                        href={currentActive.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="notice-detail-link-btn"
                      >
                        <span>관련 공지 원문 보기</span>
                        <ExternalLink size={14} />
                      </a>
                    </div>
                  )}
                </article>
              ) : (
                <div className="notice-detail-empty">
                  <p>등록된 공지사항이 없습니다.</p>
                </div>
              )}
            </main>
          </div>
        </>
      )}
    </ModalShell>
  );
}

export default memo(NoticeModal);
