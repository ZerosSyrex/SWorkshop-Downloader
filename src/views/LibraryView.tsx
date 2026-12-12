import { useMemo, useState, type ChangeEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUpCircle,
  Copy,
  Download,
  FolderOpen,
  FolderSearch,
  Library,
  Loader2,
  Package,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { formatTemplate, useI18n } from '../i18n';
import { SPRING_SNAPPY } from '../lib/motion';
import {
  formatBytes,
  formatErrorMessage,
  formatUnixTime,
  revealPathInExplorer,
} from '../lib/tauri';
import type { GameProfile, InstalledMod, LibraryViewProps } from '../types/contracts';

export function LibraryView({
  mods,
  profiles,
  appMappings,
  onRefreshMods,
  onScanInstalledMods,
  onOpenGamesTab,
  onToggleModEnabled,
  onUninstallMod,
  onCheckUpdates,
  onUpdateMod,
  onUpdateAllMods,
  onExportModlist,
  onImportModlist,
  onNotify,
}: LibraryViewProps) {
  const { t } = useI18n();

  const [selectedAppId, setSelectedAppId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [scanningMods, setScanningMods] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [busyModIds, setBusyModIds] = useState<Set<string>>(new Set());

  const [confirmUninstallMod, setConfirmUninstallMod] = useState<InstalledMod | null>(null);
  const [modlistModalMode, setModlistModalMode] = useState<'export' | 'import' | null>(null);
  const [modlistJson, setModlistJson] = useState('');
  const [modlistSubmitting, setModlistSubmitting] = useState(false);

  const profileByAppId = useMemo(() => {
    const map = new Map<number, GameProfile>();
    for (const p of profiles) {
      if (!map.has(p.appId)) {
        map.set(p.appId, p);
      }
    }
    return map;
  }, [profiles]);

  const gameOptions = useMemo(() => {
    const appIds = new Set<number>();
    for (const m of appMappings) appIds.add(m.appId);
    for (const mod of mods) appIds.add(mod.appId);

    return Array.from(appIds)
      .map((appId) => ({
        appId,
        label: profileByAppId.get(appId)?.name ?? formatTemplate(t.queue.unknownGame, { appId }),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [appMappings, mods, profileByAppId, t.queue.unknownGame]);

  const filteredMods = useMemo(() => {
    const appFilter = selectedAppId === 'all' ? null : Number.parseInt(selectedAppId, 10);
    const q = searchQuery.trim().toLowerCase();

    return mods.filter((mod) => {
      if (appFilter !== null && mod.appId !== appFilter) {
        return false;
      }
      if (!q) return true;
      return (
        mod.title.toLowerCase().includes(q) ||
        mod.author.toLowerCase().includes(q) ||
        mod.publishedFileId.toLowerCase().includes(q) ||
        String(mod.appId).includes(q)
      );
    });
  }, [mods, selectedAppId, searchQuery]);

  const outdatedMods = useMemo(
    () => filteredMods.filter((mod) => mod.updateAvailable),
    [filteredMods],
  );

  const handleUpdateAll = async () => {
    if (updatingAll || outdatedMods.length === 0) return;
    setUpdatingAll(true);
    try {
      await onUpdateAllMods(outdatedMods);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setUpdatingAll(false);
    }
  };

  const setModBusy = (modId: string, busy: boolean) => {
    setBusyModIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(modId);
      else next.delete(modId);
      return next;
    });
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const appFilter = selectedAppId === 'all' ? null : Number.parseInt(selectedAppId, 10);
      await onRefreshMods(appFilter);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleScanMods = async () => {
    if (scanningMods) return;
    if (appMappings.length === 0) {
      onNotify('warning', t.library.scanNoMappedGames);
      onOpenGamesTab();
      return;
    }
    setScanningMods(true);
    try {
      const appFilter = selectedAppId === 'all' ? null : Number.parseInt(selectedAppId, 10);
      const res = await onScanInstalledMods(appFilter);
      const warnDetail = res.warnings.length > 0 ? res.warnings.slice(0, 3).join(' · ') : undefined;
      if (res.importedCount > 0) {
        onNotify(
          'success',
          formatTemplate(t.library.scanImportedToast, {
            imported: res.importedCount,
            tracked: res.alreadyTrackedCount,
          }),
          warnDetail,
        );
      } else if (res.alreadyTrackedCount > 0) {
        onNotify(
          'info',
          formatTemplate(t.library.scanUpToDateToast, { tracked: res.alreadyTrackedCount }),
          warnDetail,
        );
      } else {
        onNotify('info', t.library.scanEmptyDirToast, warnDetail);
      }
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setScanningMods(false);
    }
  };

  const handleCheckUpdates = async () => {
    if (checkingUpdates) return;
    setCheckingUpdates(true);
    try {
      const appFilter = selectedAppId === 'all' ? null : Number.parseInt(selectedAppId, 10);
      const results = await onCheckUpdates(appFilter);
      const totalUpdates = results.reduce((sum, r) => sum + r.updatesAvailable.length, 0);
      if (totalUpdates > 0) {
        onNotify('info', formatTemplate(t.library.updatesFound, { count: totalUpdates }));
      } else {
        onNotify('success', t.library.noUpdatesFound);
      }
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleToggle = async (mod: InstalledMod) => {
    setModBusy(mod.id, true);
    try {
      await onToggleModEnabled(mod.id, !mod.enabled);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setModBusy(mod.id, false);
    }
  };

  const handleUpdate = async (mod: InstalledMod) => {
    setModBusy(mod.id, true);
    try {
      await onUpdateMod(mod);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setModBusy(mod.id, false);
    }
  };

  const handleConfirmUninstall = async () => {
    if (!confirmUninstallMod) return;
    const mod = confirmUninstallMod;
    setModBusy(mod.id, true);
    try {
      await onUninstallMod(mod.id);
      setConfirmUninstallMod(null);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setModBusy(mod.id, false);
    }
  };

  const handleExportClick = async () => {
    let targetAppId: number | null =
      selectedAppId === 'all' ? null : Number.parseInt(selectedAppId, 10);
    if (targetAppId === null && gameOptions.length === 1) {
      targetAppId = gameOptions[0].appId;
    }
    if (targetAppId === null) {
      onNotify('warning', t.library.selectGameForExport);
      return;
    }
    try {
      const jsonStr = await onExportModlist(targetAppId);
      setModlistJson(jsonStr);
      setModlistModalMode('export');
      try {
        const parsed = JSON.parse(jsonStr) as { mods?: unknown[] };
        onNotify(
          'success',
          formatTemplate(t.library.exportSuccess, { count: parsed.mods?.length ?? 0 }),
        );
      } catch {
        // Ignore count toast if non-standard payload
      }
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const handleImportSubmit = async () => {
    if (!modlistJson.trim() || modlistSubmitting) return;
    setModlistSubmitting(true);
    try {
      const res = await onImportModlist(modlistJson);
      onNotify(
        'success',
        formatTemplate(t.library.importSuccess, {
          total: res.totalInList,
          queued: res.enqueuedJobs.length,
          synced: res.syncedStates,
          skipped: res.skippedAlreadyInstalled,
        }),
        res.warnings.length > 0 ? res.warnings.join('; ') : undefined,
      );
      setModlistModalMode(null);
      setModlistJson('');
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setModlistSubmitting(false);
    }
  };

  const handleFileImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setModlistJson(text);
  };

  const handleDownloadJsonFile = () => {
    const blob = new Blob([modlistJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `modlist-${selectedAppId === 'all' ? 'game' : selectedAppId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(modlistJson);
      onNotify('success', t.app.copied);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const handleReveal = async (path: string) => {
    try {
      await revealPathInExplorer(path);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  return (
    <div className="page-shell-wide">
      {/* Header */}
      <div className="page-header" style={{ alignItems: 'center' }}>
        <div style={{ flex: '1 1 300px', minWidth: 0 }}>
          <h1 className="page-title">{t.library.title}</h1>
          <p className="page-subtitle">{t.library.subtitle}</p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flexShrink: 0 }}>
          <AnimatePresence>
            {outdatedMods.length > 0 && (
              <motion.button
                type="button"
                className="btn btn-sm btn-primary"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={SPRING_SNAPPY}
                onClick={handleUpdateAll}
                disabled={updatingAll}
              >
                {updatingAll ? <Loader2 size={13} className="spin" /> : <ArrowUpCircle size={13} />}
                <span>
                  {updatingAll
                    ? t.library.updatingAll
                    : formatTemplate(t.library.updateAll, { count: outdatedMods.length })}
                </span>
              </motion.button>
            )}
          </AnimatePresence>

          <button
            type="button"
            className="btn btn-sm"
            onClick={handleScanMods}
            disabled={scanningMods}
          >
            {scanningMods ? <Loader2 size={13} className="spin" /> : <FolderSearch size={13} />}
            <span>{scanningMods ? t.library.scanningMods : t.library.scanMods}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={handleCheckUpdates}
            disabled={checkingUpdates || mods.length === 0}
          >
            {checkingUpdates ? <Loader2 size={13} className="spin" /> : <ArrowUpCircle size={13} />}
            <span>{checkingUpdates ? t.library.checkingUpdates : t.library.checkUpdates}</span>
          </button>

          <button type="button" className="btn btn-sm" onClick={handleExportClick}>
            <Download size={13} />
            <span>{t.library.exportModlist}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setModlistJson('');
              setModlistModalMode('import');
            }}
          >
            <Upload size={13} />
            <span>{t.library.importModlist}</span>
          </button>

          <button type="button" className="btn btn-sm btn-ghost" onClick={handleRefresh} disabled={refreshing} title={t.library.refresh}>
            <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
            <span>{t.library.refresh}</span>
          </button>
        </div>
      </div>

      {/* Inline Filter Bar (Clean, Unboxed) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 260px) 1fr', gap: 10 }}>
        <select
          className="select"
          value={selectedAppId}
          onChange={(e) => setSelectedAppId(e.target.value)}
        >
          <option value="all">{t.library.allGames}</option>
          {gameOptions.map((g) => (
            <option key={g.appId} value={String(g.appId)}>
              {g.label} ({g.appId})
            </option>
          ))}
        </select>

        <div className="search-input-wrap">
          <Search size={14} className="search-input-icon" />
          <input
            type="text"
            className="input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.library.searchPlaceholder}
          />
        </div>
      </div>

      {/* Mods Table / Serene Empty State */}
      {filteredMods.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon">
            <Library size={20} strokeWidth={1.65} />
          </div>
          <div className="empty-state-title">{t.library.emptyTitle}</div>
          <p className="empty-state-desc">{t.library.emptyDesc}</p>
          {!searchQuery.trim() && (
            <div style={{ marginTop: 14 }}>
              {appMappings.length > 0 ? (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={handleScanMods}
                  disabled={scanningMods}
                >
                  {scanningMods ? <Loader2 size={13} className="spin" /> : <FolderSearch size={13} />}
                  <span>{scanningMods ? t.library.scanningMods : t.library.scanMods}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onOpenGamesTab}
                >
                  <FolderSearch size={13} />
                  <span>{t.library.mapGameFirstBtn}</span>
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t.library.colMod}</th>
                <th>{t.library.colGame}</th>
                <th>{t.library.colVersion}</th>
                <th>{t.library.colMode}</th>
                <th>{t.library.colSize}</th>
                <th>{t.library.colStatus}</th>
                <th style={{ textAlign: 'right' }}>{t.library.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {filteredMods.map((mod) => {
                const profile = profileByAppId.get(mod.appId);
                const isBusy = busyModIds.has(mod.id);
                const isLocalMod = mod.publishedFileId.startsWith('local:');
                return (
                  <tr key={mod.id} className={mod.enabled ? '' : 'row-dimmed'}>
                    <td style={{ maxWidth: 360 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                        {mod.previewUrl ? (
                          <img
                            src={mod.previewUrl}
                            alt=""
                            style={{
                              width: 38,
                              height: 38,
                              objectFit: 'cover',
                              borderRadius: 'var(--radius-sm)',
                              border: '1px solid var(--border-subtle)',
                              flexShrink: 0,
                            }}
                          />
                        ) : (
                          <div
                            style={{
                              width: 38,
                              height: 38,
                              borderRadius: 'var(--radius-sm)',
                              border: '1px solid var(--border-subtle)',
                              backgroundColor: 'var(--bg-obsidian)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: 'var(--text-muted)',
                              flexShrink: 0,
                            }}
                          >
                            <Package size={15} strokeWidth={1.6} />
                          </div>
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div className="truncate" style={{ fontWeight: 600, color: 'var(--text-primary)' }} title={mod.title}>
                            {mod.title}
                          </div>
                          <div className="font-mono text-muted truncate" style={{ fontSize: 11 }}>
                            {isLocalMod ? t.library.localModTag : `#${mod.publishedFileId}`}
                            {mod.author ? ` · ${mod.author}` : ''}
                          </div>
                          <div
                            className="font-mono text-muted truncate"
                            style={{ fontSize: 10.5, opacity: 0.78 }}
                            title={mod.installPath}
                          >
                            {mod.installPath}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td>
                      <div style={{ fontWeight: 500 }}>
                        {profile ? profile.name : formatTemplate(t.queue.unknownGame, { appId: mod.appId })}
                      </div>
                      <div className="font-mono text-muted" style={{ fontSize: 11 }}>
                        AppID {mod.appId}
                      </div>
                    </td>

                    <td>
                      <div className="font-mono text-secondary" style={{ fontSize: 11.5 }}>
                        {formatUnixTime(mod.localTimeUpdated)}
                      </div>
                      {mod.updateAvailable && (
                        <div style={{ marginTop: 4 }}>
                          <StatusBadge status="update_available" />
                        </div>
                      )}
                    </td>

                    <td>
                      <span className="badge font-mono">{mod.installMode}</span>
                    </td>

                    <td className="font-mono text-secondary" style={{ whiteSpace: 'nowrap' }}>
                      {formatBytes(mod.sizeBytes)}
                    </td>

                    <td>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={mod.enabled}
                          aria-label={mod.enabled ? t.library.disable : t.library.enable}
                          title={mod.enabled ? t.library.disable : t.library.enable}
                          className={`switch success ${mod.enabled ? 'checked' : ''}`}
                          disabled={isBusy}
                          onClick={() => handleToggle(mod)}
                        >
                          <motion.span
                            className="switch-thumb"
                            animate={{ x: mod.enabled ? 17 : 0 }}
                            transition={SPRING_SNAPPY}
                          />
                        </button>
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 500,
                            color: mod.enabled ? 'var(--status-success)' : 'var(--text-muted)',
                          }}
                        >
                          {mod.enabled ? t.status.enabled : t.status.disabled}
                        </span>
                      </div>
                    </td>

                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {mod.updateAvailable && (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            disabled={isBusy}
                            onClick={() => handleUpdate(mod)}
                          >
                            <ArrowUpCircle size={12} />
                            <span>{t.library.updateNow}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          className="btn btn-xs btn-icon btn-ghost"
                          title={t.app.openFolder}
                          aria-label={t.app.openFolder}
                          onClick={() => handleReveal(mod.installPath)}
                        >
                          <FolderOpen size={13} />
                        </button>

                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          disabled={isBusy}
                          onClick={() => setConfirmUninstallMod(mod)}
                        >
                          <Trash2 size={11.5} />
                          <span>{t.library.uninstall}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Uninstall Confirmation Modal */}
      {confirmUninstallMod && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-panel modal-sm">
            <div className="modal-header">
              <h2 className="modal-title">{t.library.uninstall}</h2>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setConfirmUninstallMod(null)}
                aria-label={t.app.closeBtn}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0 }}>
                {formatTemplate(t.library.uninstallConfirm, { title: confirmUninstallMod.title })}
              </p>
              <div className="font-mono text-muted" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                {confirmUninstallMod.installPath}
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setConfirmUninstallMod(null)}>
                {t.app.cancel}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busyModIds.has(confirmUninstallMod.id)}
                onClick={handleConfirmUninstall}
              >
                {t.app.confirm}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modlist Export / Import Modal */}
      {modlistModalMode && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-panel">
            <div className="modal-header">
              <h2 className="modal-title">
                {modlistModalMode === 'export' ? t.library.exportModlist : t.library.importModlist}
              </h2>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setModlistModalMode(null)}
                aria-label={t.app.closeBtn}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              {modlistModalMode === 'import' && (
                <div className="field">
                  <input type="file" accept=".json,application/json" onChange={handleFileImport} />
                </div>
              )}
              <textarea
                className="textarea font-mono"
                rows={12}
                value={modlistJson}
                readOnly={modlistModalMode === 'export'}
                onChange={(e) => setModlistJson(e.target.value)}
                placeholder='{"schemaVersion":1,"appId":4000,"mods":[]}'
              />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModlistModalMode(null)}>
                {t.app.closeBtn}
              </button>
              {modlistModalMode === 'export' ? (
                <>
                  <button type="button" className="btn" onClick={handleCopyJson}>
                    <Copy size={13} />
                    <span>{t.app.copy}</span>
                  </button>
                  <button type="button" className="btn btn-primary" onClick={handleDownloadJsonFile}>
                    <Download size={13} />
                    <span>{t.library.exportModlist}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={modlistSubmitting || !modlistJson.trim()}
                  onClick={handleImportSubmit}
                >
                  {modlistSubmitting ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}
                  <span>{t.library.importModlist}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
