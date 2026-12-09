import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  ExternalLink,
  Layers,
  Loader2,
  Package,
  Search,
  Tag,
} from 'lucide-react';
import { formatTemplate, useI18n } from '../i18n';
import { EASE_OUT_EXPO, handleGlassSpotlightMove, SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';
import {
  browseWorkshop,
  formatBytes,
  formatErrorMessage,
  formatUnixTime,
  openExternalUrl,
} from '../lib/tauri';
import type {
  BrowserViewProps,
  WorkshopBrowseResult,
  WorkshopItemDetails,
  WorkshopSort,
} from '../types/contracts';

const SORT_OPTIONS: Array<{ value: WorkshopSort; labelKey: 'sortTrend' | 'sortRecent' | 'sortTopRated' | 'sortSubscribed' }> = [
  { value: 'trend', labelKey: 'sortTrend' },
  { value: 'mostrecent', labelKey: 'sortRecent' },
  { value: 'toprated', labelKey: 'sortTopRated' },
  { value: 'mostsubscribed', labelKey: 'sortSubscribed' },
];

export function BrowserView({
  profiles,
  appMappings,
  onQueueItem,
  onOpenCollection,
  onResolveBatch,
  onNotify,
}: BrowserViewProps) {
  const { t } = useI18n();

  const sortedProfiles = useMemo(
    () => [...profiles].sort((a, b) => a.name.localeCompare(b.name)),
    [profiles],
  );

  const defaultAppId = useMemo(() => {
    if (appMappings.length > 0) return appMappings[0].appId;
    if (sortedProfiles.length > 0) return sortedProfiles[0].appId;
    return 602960;
  }, [appMappings, sortedProfiles]);

  const [selectedProfileAppId, setSelectedProfileAppId] = useState<string>(String(defaultAppId));
  const [customAppId, setCustomAppId] = useState<string>(String(defaultAppId));
  const userTouchedGameRef = useRef(false);

  useEffect(() => {
    if (userTouchedGameRef.current) return;
    if (sortedProfiles.length === 0 && appMappings.length === 0) return;
    const nextStr = String(defaultAppId);
    const hasMatchingProfile = sortedProfiles.some((p) => String(p.appId) === nextStr);
    setCustomAppId(nextStr);
    setSelectedProfileAppId(hasMatchingProfile ? nextStr : '__custom__');
  }, [defaultAppId, sortedProfiles, appMappings.length]);
  const [searchText, setSearchText] = useState('');
  const [sort, setSort] = useState<WorkshopSort>('trend');
  const [requiredTag, setRequiredTag] = useState('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<WorkshopBrowseResult | null>(null);
  const [selectedItem, setSelectedItem] = useState<WorkshopItemDetails | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const effectiveAppId = useMemo(() => {
    if (selectedProfileAppId === '__custom__') {
      const parsed = Number.parseInt(customAppId.trim(), 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    const parsed = Number.parseInt(selectedProfileAppId, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [selectedProfileAppId, customAppId]);

  const runSearch = async (targetPage: number) => {
    if (effectiveAppId <= 0 || loading) return;
    setLoading(true);
    try {
      const res = await browseWorkshop({
        appId: effectiveAppId,
        searchText: searchText.trim(),
        sort,
        page: targetPage,
        requiredTag: requiredTag.trim() ? requiredTag.trim() : null,
      });
      setResult(res);
      setPage(res.page);
      setSelectedItem((prev) => {
        if (prev) {
          const match = res.items.find((i) => i.publishedFileId === prev.publishedFileId);
          if (match) return match;
        }
        return res.items[0] ?? null;
      });
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSearchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await runSearch(1);
  };

  const handleQueue = async (item: WorkshopItemDetails) => {
    setBusyActionId(item.publishedFileId);
    try {
      await onQueueItem(item);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleInspect = async (item: WorkshopItemDetails) => {
    setBusyActionId(item.publishedFileId);
    try {
      if (item.isCollection) {
        await onOpenCollection(item.publishedFileId);
      } else {
        await onResolveBatch(item.publishedFileId);
      }
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleOpenSteam = async (publishedFileId: string) => {
    try {
      await openExternalUrl(`https://steamcommunity.com/sharedfiles/filedetails/?id=${publishedFileId}`);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const mappedAppSet = useMemo(() => new Set(appMappings.map((m) => m.appId)), [appMappings]);

  return (
    <div className="page-shell-wide">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">{t.browser.title}</h1>
          <p className="page-subtitle">{t.browser.subtitle}</p>
        </div>

        {result && (
          <span className={`badge ${result.usedApiKey ? 'badge-accent' : ''}`}>
            <span>{result.usedApiKey ? t.browser.modeApiKey : t.browser.modeScraper}</span>
          </span>
        )}
      </div>

      {/* Clean 2-Tier Search & Filter Bar */}
      <form
        onSubmit={handleSearchSubmit}
        className="setting-group glass-spotlight"
        onMouseMove={handleGlassSpotlightMove}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(200px, 260px) 1fr auto',
            gap: 10,
            padding: '12px 14px',
            alignItems: 'center',
          }}
        >
          <select
            className="select"
            aria-label={t.browser.gameSelectLabel}
            value={selectedProfileAppId}
            onChange={(e) => {
              const val = e.target.value;
              userTouchedGameRef.current = true;
              setSelectedProfileAppId(val);
              if (val !== '__custom__') {
                setCustomAppId(val);
              }
            }}
          >
            {sortedProfiles.map((p) => (
              <option key={p.id} value={String(p.appId)}>
                {p.name} ({p.appId}){mappedAppSet.has(p.appId) ? ' •' : ''}
              </option>
            ))}
            <option value="__custom__">{t.browser.customAppIdLabel}</option>
          </select>

          <div className="search-input-wrap">
            <Search size={14} className="search-input-icon" />
            <input
              type="text"
              className="input"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={t.browser.searchPlaceholder}
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading || effectiveAppId <= 0}
          >
            {loading ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
            <span>{loading ? t.browser.searching : t.browser.searchBtn}</span>
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            padding: '9px 14px',
            backgroundColor: 'rgba(255, 255, 255, 0.018)',
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span className="text-muted" style={{ fontSize: 11.5 }}>{t.browser.sortLabel}</span>
            <select
              className="select"
              style={{ width: 'auto', minWidth: 175, padding: '5px 30px 5px 10px', fontSize: 12 }}
              value={sort}
              onChange={(e) => setSort(e.target.value as WorkshopSort)}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {t.browser[opt.labelKey]}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: 170 }}>
            <span className="text-muted" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>AppID</span>
            <input
              type="number"
              min={1}
              className="input font-mono"
              style={{ padding: '5px 9px', fontSize: 12 }}
              value={customAppId}
              onChange={(e) => {
                const rawVal = e.target.value;
                userTouchedGameRef.current = true;
                setCustomAppId(rawVal);
                const matched = sortedProfiles.find((p) => String(p.appId) === rawVal.trim());
                setSelectedProfileAppId(matched ? String(matched.appId) : '__custom__');
              }}
            />
          </div>

          <div className="search-input-wrap" style={{ width: 200 }}>
            <Tag size={12.5} className="search-input-icon" />
            <input
              type="text"
              className="input"
              style={{ padding: '5px 10px 5px 30px', fontSize: 12 }}
              value={requiredTag}
              onChange={(e) => setRequiredTag(e.target.value)}
              placeholder={t.browser.tagPlaceholder}
            />
          </div>
        </div>
      </form>

      {/* Main Content: Grid + Sticky Preview Drawer */}
      {!result ? (
        <div className="empty-state">
          <div className="empty-state-icon">
            <Compass size={20} strokeWidth={1.65} />
          </div>
          <div className="empty-state-title">{t.browser.emptyTitle}</div>
          <p className="empty-state-desc">{t.browser.emptyDesc}</p>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) 356px',
            gap: 18,
            alignItems: 'start',
          }}
        >
          {/* Workshop Cards Grid */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: 12,
              }}
            >
              {result.items.map((item, idx) => {
                const isSelected = selectedItem?.publishedFileId === item.publishedFileId;
                const isBusy = busyActionId === item.publishedFileId;
                return (
                  <motion.div
                    key={item.publishedFileId}
                    initial={{ opacity: 0, y: 12, scale: 0.975 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{
                      ...SPRING_SMOOTH,
                      delay: Math.min(idx * 0.024, 0.28),
                    }}
                    whileHover={{ y: -3, transition: SPRING_SNAPPY }}
                    whileTap={{ scale: 0.985, transition: SPRING_SNAPPY }}
                    className={`workshop-card glass-spotlight ${isSelected ? 'selected' : ''}`}
                    onMouseMove={handleGlassSpotlightMove}
                    onClick={() => setSelectedItem(item)}
                  >
                    <div className="workshop-card-media">
                      {item.previewUrl ? (
                        <img src={item.previewUrl} alt="" loading="lazy" />
                      ) : (
                        <div
                          style={{
                            width: '100%',
                            height: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--text-muted)',
                          }}
                        >
                          <Package size={24} strokeWidth={1.4} />
                        </div>
                      )}

                      {item.isCollection && (
                        <span
                          className="badge badge-accent"
                          style={{ position: 'absolute', top: 8, left: 8, zIndex: 2 }}
                        >
                          {t.collectionModal.collectionBadge}
                        </span>
                      )}

                      <button
                        type="button"
                        className="btn btn-xs btn-primary workshop-card-quick"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleQueue(item);
                        }}
                      >
                        {isBusy ? (
                          <Loader2 size={11.5} className="spin" />
                        ) : item.isCollection ? (
                          <Layers size={11.5} />
                        ) : (
                          <Download size={11.5} />
                        )}
                        <span>{item.isCollection ? t.collectionModal.collectionBadge : t.library.updateNow === 'Update' ? 'Queue' : 'Tải'}</span>
                      </button>
                    </div>

                    <div style={{ padding: '11px 12px 12px', display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                      <div
                        className="line-clamp-2"
                        style={{ fontWeight: 600, fontSize: 13, lineHeight: 1.35, color: 'var(--text-primary)' }}
                        title={item.title}
                      >
                        {item.title || `Workshop #${item.publishedFileId}`}
                      </div>

                      <div className="text-secondary truncate" style={{ fontSize: 11.5 }}>
                        {item.author || '--'}
                      </div>

                      <div
                        className="font-mono text-muted"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 11,
                          marginTop: 'auto',
                          paddingTop: 6,
                          borderTop: '1px solid var(--border-subtle)',
                        }}
                      >
                        <span>{item.fileSize > 0 ? formatBytes(item.fileSize) : '--'}</span>
                        <span>{item.subscriptions.toLocaleString()} {t.browser.subscribers}</span>
                        <span
                          className={item.fileUrl ? 'text-success' : 'text-accent'}
                          style={{ fontWeight: 600 }}
                        >
                          {item.fileUrl ? t.collectionModal.httpTag : 'CMD'}
                        </span>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>

            {/* Clean Pagination */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={loading || page <= 1}
                onClick={() => runSearch(page - 1)}
              >
                <ChevronLeft size={14} />
                <span>{t.browser.prevPage}</span>
              </button>

              <span className="font-mono text-secondary" style={{ fontSize: 12 }}>
                {formatTemplate(t.browser.pageLabel, { page })}
              </span>

              <button
                type="button"
                className="btn btn-sm"
                disabled={loading || !result.hasNextPage}
                onClick={() => runSearch(page + 1)}
              >
                <span>{t.browser.nextPage}</span>
                <ChevronRight size={14} />
              </button>
            </div>
          </div>

          {/* Sticky Inspector Drawer */}
          <aside className="panel" style={{ position: 'sticky', top: 0, overflow: 'hidden' }}>
            <AnimatePresence mode="wait">
            {!selectedItem ? (
              <motion.div
                key="empty-preview"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14 }}
                className="panel-body text-muted"
                style={{ textAlign: 'center', padding: '48px 18px' }}
              >
                {t.browser.noPreviewSelected}
              </motion.div>
            ) : (
              <motion.div
                key={selectedItem.publishedFileId}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              >
                {selectedItem.previewUrl && (
                  <div style={{ aspectRatio: '16 / 9', backgroundColor: '#090B0E', borderBottom: '1px solid var(--border-subtle)', overflow: 'hidden' }}>
                    <img
                      src={selectedItem.previewUrl}
                      alt=""
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  </div>
                )}

                <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                      <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: '-0.015em', color: 'var(--text-primary)', lineHeight: 1.35 }}>
                        {selectedItem.title}
                      </h2>
                      {selectedItem.isCollection && (
                        <span className="badge badge-accent">{t.collectionModal.collectionBadge}</span>
                      )}
                    </div>
                    <div className="font-mono text-muted" style={{ fontSize: 11.5, marginTop: 5 }}>
                      #{selectedItem.publishedFileId} · AppID {selectedItem.appId}
                      {selectedItem.author ? ` · ${selectedItem.author}` : ''}
                    </div>
                  </div>

                  {/* Clean Spec Matrix */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: '10px 14px',
                      padding: '12px 0',
                      borderTop: '1px solid var(--border-subtle)',
                      borderBottom: '1px solid var(--border-subtle)',
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <div className="text-muted" style={{ fontSize: 11, marginBottom: 2 }}>{t.browser.fileSize}</div>
                      <div className="font-mono" style={{ fontWeight: 500 }}>{selectedItem.fileSize > 0 ? formatBytes(selectedItem.fileSize) : '--'}</div>
                    </div>
                    <div>
                      <div className="text-muted" style={{ fontSize: 11, marginBottom: 2 }}>{t.browser.updated}</div>
                      <div className="font-mono" style={{ fontWeight: 500 }}>{formatUnixTime(selectedItem.timeUpdated)}</div>
                    </div>
                    <div>
                      <div className="text-muted" style={{ fontSize: 11, marginBottom: 2 }}>{t.browser.subscriptions}</div>
                      <div className="font-mono" style={{ fontWeight: 500 }}>{selectedItem.subscriptions.toLocaleString()}</div>
                    </div>
                    <div>
                      <div className="text-muted" style={{ fontSize: 11, marginBottom: 2 }}>{t.browser.downloadPath}</div>
                      <div className={selectedItem.fileUrl ? 'text-success' : 'text-accent'} style={{ fontWeight: 500, fontSize: 11.5 }}>
                        {selectedItem.fileUrl ? t.browser.pathHttp : t.browser.pathSteamcmd}
                      </div>
                    </div>
                  </div>

                  {/* Primary & Secondary Actions */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ height: 35 }}
                      disabled={busyActionId === selectedItem.publishedFileId}
                      onClick={() => handleQueue(selectedItem)}
                    >
                      {busyActionId === selectedItem.publishedFileId ? (
                        <Loader2 size={14} className="spin" />
                      ) : selectedItem.isCollection ? (
                        <Layers size={14} />
                      ) : (
                        <Download size={14} />
                      )}
                      <span>
                        {selectedItem.isCollection ? t.browser.openCollection : t.browser.queueDownload}
                      </span>
                    </button>

                    <div style={{ display: 'flex', gap: 8 }}>
                      {(selectedItem.isCollection || selectedItem.children.length > 0) && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ flex: 1 }}
                          disabled={busyActionId === selectedItem.publishedFileId}
                          onClick={() => handleInspect(selectedItem)}
                        >
                          <Layers size={13} />
                          <span>
                            {selectedItem.isCollection
                              ? t.browser.openCollection
                              : formatTemplate(t.browser.dependencies, { count: selectedItem.children.length })}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flex: 1 }}
                        onClick={() => handleOpenSteam(selectedItem.publishedFileId)}
                      >
                        <ExternalLink size={13} />
                        <span>{t.browser.openInBrowser}</span>
                      </button>
                    </div>
                  </div>

                  {/* Tags */}
                  {selectedItem.tags.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {selectedItem.tags.map((tag) => (
                        <span key={tag} className="badge">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Description */}
                  {selectedItem.description && (
                    <div
                      className="selectable text-secondary"
                      style={{
                        maxHeight: 170,
                        overflowY: 'auto',
                        padding: 11,
                        borderRadius: 'var(--radius-md)',
                        backgroundColor: 'var(--bg-input)',
                        border: '1px solid var(--border-subtle)',
                        fontSize: 12,
                        lineHeight: 1.55,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                      }}
                    >
                      {selectedItem.description}
                    </div>
                  )}
                </div>
              </motion.div>
            )}
            </AnimatePresence>
          </aside>
        </div>
      )}
    </div>
  );
}
