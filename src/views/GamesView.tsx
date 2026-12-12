import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  FolderGit2,
  FolderOpen,
  FolderSearch,
  Loader2,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { formatTemplate, useI18n } from '../i18n';
import { handleGlassSpotlightMove, SPRING_SMOOTH } from '../lib/motion';
import {
  formatErrorMessage,
  openDirectoryPath,
  pickDirectory,
  scanCrackedGames,
} from '../lib/tauri';
import type {
  AppMapping,
  GameProfile,
  GamesViewProps,
  ScanCandidate,
} from '../types/contracts';

function joinWinPath(base: string, sub: string): string {
  const cleanBase = base.replace(/[\\/]+$/, '');
  const cleanSub = sub.replace(/^[\\/]+/, '').replace(/\//g, '\\');
  return cleanSub ? `${cleanBase}\\${cleanSub}` : cleanBase;
}

export function GamesView({
  profiles,
  appMappings,
  stagedUnmappedAppIds,
  initialFocusAppId,
  onClearFocusAppId,
  onSaveMapping,
  onDeleteMapping,
  onScanExistingMods,
  onInstallStagedForApp,
  onNotify,
}: GamesViewProps) {
  const { t } = useI18n();

  // Scanner state
  const [scanRoot, setScanRoot] = useState('');
  const [scanDepth, setScanDepth] = useState(4);
  const [scanning, setScanning] = useState(false);
  const [scanningAppId, setScanningAppId] = useState<number | null>(null);
  const [scanResults, setScanResults] = useState<ScanCandidate[] | null>(null);
  const [candidateProfileOverrides, setCandidateProfileOverrides] = useState<Record<number, string>>({});

  // Manual mapping editor state
  const [manualOpen, setManualOpen] = useState(false);
  const [manualAppId, setManualAppId] = useState('');
  const [manualProfileId, setManualProfileId] = useState('');
  const [manualGameRoot, setManualGameRoot] = useState('');
  const [manualModDir, setManualModDir] = useState('');
  const [savingMapping, setSavingMapping] = useState(false);

  // Confirmation
  const [confirmDeleteMapping, setConfirmDeleteMapping] = useState<AppMapping | null>(null);

  const profileById = useMemo(() => {
    const map = new Map<string, GameProfile>();
    for (const p of profiles) map.set(p.id, p);
    return map;
  }, [profiles]);

  const profileByAppId = useMemo(() => {
    const map = new Map<number, GameProfile>();
    for (const p of profiles) {
      if (!map.has(p.appId)) map.set(p.appId, p);
    }
    return map;
  }, [profiles]);

  const sortedProfiles = useMemo(
    () => [...profiles].sort((a, b) => a.name.localeCompare(b.name)),
    [profiles],
  );

  const stagedUnmappedSet = useMemo(
    () => new Set(stagedUnmappedAppIds),
    [stagedUnmappedAppIds],
  );

  useEffect(() => {
    if (initialFocusAppId === null) return;
    const matchedProfile = profileByAppId.get(initialFocusAppId);
    setManualAppId(String(initialFocusAppId));
    setManualProfileId(matchedProfile?.id ?? sortedProfiles[0]?.id ?? '');
    setManualGameRoot('');
    setManualModDir('');
    setManualOpen(true);
    onClearFocusAppId();
  }, [initialFocusAppId, onClearFocusAppId, profileByAppId, sortedProfiles]);

  const handlePickScanRoot = async () => {
    try {
      const picked = await pickDirectory(t.games.scannerTitle, scanRoot || undefined);
      if (picked) setScanRoot(picked);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const handleScan = async () => {
    if (!scanRoot.trim() || scanning) return;
    setScanning(true);
    try {
      const candidates = await scanCrackedGames(scanRoot.trim(), scanDepth);
      setScanResults(candidates);
      setCandidateProfileOverrides({});
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setScanning(false);
    }
  };

  const handleApplyCandidate = async (candidate: ScanCandidate, index: number) => {
    const chosenProfileId =
      candidateProfileOverrides[index] ??
      candidate.matchedProfileId ??
      (candidate.appId ? profileByAppId.get(candidate.appId)?.id : undefined) ??
      sortedProfiles[0]?.id ??
      '';
    const profile = profileById.get(chosenProfileId);
    const resolvedAppId = candidate.appId ?? profile?.appId ?? 0;

    if (resolvedAppId <= 0 || !chosenProfileId) {
      onNotify('warning', t.profileModal.validationRequired);
      return;
    }

    try {
      await onSaveMapping({
        appId: resolvedAppId,
        gameRoot: candidate.gameRoot,
        modDir: candidate.suggestedModDir,
        profileId: chosenProfileId,
        detectedBy: candidate.detectedBy,
        updatedAt: Math.floor(Date.now() / 1000),
      });
      onNotify('success', formatTemplate(t.games.saveMappingSuccess, { appId: resolvedAppId }));
      try {
        const scanRes = await onScanExistingMods(resolvedAppId);
        if (scanRes.importedCount > 0) {
          onNotify(
            'success',
            formatTemplate(t.games.saveMappingImportedHint, { count: scanRes.importedCount }),
          );
        }
      } catch {
        // Non-fatal if mod folder does not exist yet
      }
      if (stagedUnmappedSet.has(resolvedAppId)) {
        await onInstallStagedForApp(resolvedAppId);
      }
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const openEditMapping = (mapping: AppMapping) => {
    setManualAppId(String(mapping.appId));
    setManualProfileId(mapping.profileId);
    setManualGameRoot(mapping.gameRoot);
    setManualModDir(mapping.modDir);
    setManualOpen(true);
  };

  const handleSaveManualMapping = async () => {
    const appIdNum = Number.parseInt(manualAppId.trim(), 10);
    if (!Number.isFinite(appIdNum) || appIdNum <= 0 || !manualProfileId || !manualModDir.trim()) {
      onNotify('warning', t.profileModal.validationRequired);
      return;
    }

    setSavingMapping(true);
    try {
      await onSaveMapping({
        appId: appIdNum,
        gameRoot: manualGameRoot.trim() || manualModDir.trim(),
        modDir: manualModDir.trim(),
        profileId: manualProfileId,
        detectedBy: 'manual',
        updatedAt: Math.floor(Date.now() / 1000),
      });
      onNotify('success', formatTemplate(t.games.saveMappingSuccess, { appId: appIdNum }));
      setManualOpen(false);
      try {
        const scanRes = await onScanExistingMods(appIdNum);
        if (scanRes.importedCount > 0) {
          onNotify(
            'success',
            formatTemplate(t.games.saveMappingImportedHint, { count: scanRes.importedCount }),
          );
        }
      } catch {
        // Non-fatal if mod folder does not exist yet
      }
      if (stagedUnmappedSet.has(appIdNum)) {
        await onInstallStagedForApp(appIdNum);
      }
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setSavingMapping(false);
    }
  };

  const handleBrowseManualRoot = async () => {
    try {
      const picked = await pickDirectory(t.games.gameRootLabel, manualGameRoot || undefined);
      if (picked) {
        setManualGameRoot(picked);
        const profile = profileById.get(manualProfileId);
        if (profile && !manualModDir.trim()) {
          setManualModDir(joinWinPath(picked, profile.modSubpath));
        }
      }
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const handleScanMappedMods = async (appId: number) => {
    if (scanningAppId !== null) return;
    setScanningAppId(appId);
    try {
      const res = await onScanExistingMods(appId);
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
      setScanningAppId(null);
    }
  };

  const handleBrowseManualModDir = async () => {
    try {
      const picked = await pickDirectory(t.games.modDirLabel, manualModDir || manualGameRoot || undefined);
      if (picked) setManualModDir(picked);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  return (
    <div className="page-shell">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">{t.games.title}</h1>
          <p className="page-subtitle">{t.games.subtitle}</p>
        </div>
      </div>

      {/* Staged Unmapped Banner */}
      {stagedUnmappedAppIds.length > 0 && (
        <div className="callout callout-warning">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span style={{ fontWeight: 500 }}>
            {formatTemplate(t.games.unmappedStagedBanner, {
              apps: stagedUnmappedAppIds.join(', '),
            })}
          </span>
        </div>
      )}

      {/* 1. Cracked & Standalone Game Scanner */}
      <section>
        <div className="section-header-bar">
          <span className="section-eyebrow">
            <FolderSearch size={13.5} style={{ color: 'var(--accent-steel)' }} />
            <span>{t.games.scannerTitle}</span>
          </span>
        </div>

        <div className="setting-group glass-spotlight" onMouseMove={handleGlassSpotlightMove}>
          <div className="setting-row-stack">
            <p className="setting-desc" style={{ margin: 0 }}>
              {t.games.scannerDesc}
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 96px auto', gap: 10, alignItems: 'center', marginTop: 4 }}>
              <input
                type="text"
                className="input font-mono"
                value={scanRoot}
                onChange={(e) => setScanRoot(e.target.value)}
                placeholder={t.games.scanRootPlaceholder}
              />

              <button type="button" className="btn" onClick={handlePickScanRoot}>
                {t.app.browseFolder}
              </button>

              <select
                className="select font-mono"
                aria-label={t.games.scanDepthLabel}
                title={t.games.scanDepthLabel}
                value={scanDepth}
                onChange={(e) => setScanDepth(Number.parseInt(e.target.value, 10))}
              >
                {[1, 2, 3, 4, 5, 6].map((d) => (
                  <option key={d} value={d}>
                    D{d}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className="btn btn-primary"
                disabled={scanning || !scanRoot.trim()}
                onClick={handleScan}
              >
                {scanning ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
                <span>{scanning ? t.games.scanning : t.games.scanBtn}</span>
              </button>
            </div>
          </div>

          {scanResults !== null && (
            <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
              {scanResults.length === 0 ? (
                <div className="text-muted" style={{ padding: '14px 18px', fontSize: 12.5 }}>
                  {t.games.scanNoResults}
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>{t.games.profileLabel}</th>
                        <th>{t.games.appIdLabel}</th>
                        <th>{t.games.gameRootLabel}</th>
                        <th>{t.games.modDirLabel}</th>
                        <th style={{ textAlign: 'right' }}>{t.library.colActions}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scanResults.map((cand, idx) => {
                        const chosenProfileId =
                          candidateProfileOverrides[idx] ??
                          cand.matchedProfileId ??
                          (cand.appId ? profileByAppId.get(cand.appId)?.id : undefined) ??
                          '';
                        return (
                          <tr key={`${cand.gameRoot}-${idx}`}>
                            <td>
                              <select
                                className="select"
                                value={chosenProfileId}
                                onChange={(e) =>
                                  setCandidateProfileOverrides((prev) => ({
                                    ...prev,
                                    [idx]: e.target.value,
                                  }))
                                }
                              >
                                <option value="">--</option>
                                {sortedProfiles.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({p.appId})
                                  </option>
                                ))}
                              </select>
                              <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
                                {formatTemplate(t.games.detectedBy, { method: cand.detectedBy })}
                              </div>
                            </td>
                            <td className="font-mono">{cand.appId ?? '--'}</td>
                            <td className="font-mono" style={{ maxWidth: 210 }}>
                              <div className="truncate" title={cand.gameRoot}>
                                {cand.gameRoot}
                              </div>
                              <div className="text-muted truncate" style={{ fontSize: 10.5 }} title={cand.evidencePath}>
                                {cand.evidencePath}
                              </div>
                            </td>
                            <td className="font-mono" style={{ maxWidth: 210 }}>
                              <div className="truncate" title={cand.suggestedModDir}>
                                {cand.suggestedModDir}
                              </div>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <button
                                type="button"
                                className="btn btn-xs btn-primary"
                                onClick={() => handleApplyCandidate(cand, idx)}
                              >
                                <CheckCircle2 size={12} />
                                <span>{t.games.applyMapping}</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 2. Mapped Game Folders */}
      <section>
        <div className="section-header-bar">
          <span className="section-eyebrow">
            <FolderGit2 size={13.5} style={{ color: 'var(--accent-steel)' }} />
            <span>{t.games.mappingsTitle}</span>
          </span>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const firstProfile = sortedProfiles[0];
              setManualAppId(firstProfile ? String(firstProfile.appId) : '');
              setManualProfileId(firstProfile?.id ?? '');
              setManualGameRoot('');
              setManualModDir('');
              setManualOpen((v) => !v);
            }}
          >
            <Plus size={13} />
            <span>{t.games.addManualMapping}</span>
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <AnimatePresence>
          {manualOpen && (
            <motion.div
              className="panel"
              initial={{ opacity: 0, y: -8, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.985 }}
              transition={SPRING_SMOOTH}
              style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: 12 }}>
                <div className="field">
                  <label className="field-label">{t.games.appIdLabel}</label>
                  <input
                    type="number"
                    min={1}
                    className="input font-mono"
                    value={manualAppId}
                    onChange={(e) => {
                      setManualAppId(e.target.value);
                      const num = Number.parseInt(e.target.value, 10);
                      const match = Number.isFinite(num) ? profileByAppId.get(num) : undefined;
                      if (match) setManualProfileId(match.id);
                    }}
                  />
                </div>
                <div className="field">
                  <label className="field-label">{t.games.profileLabel}</label>
                  <select
                    className="select"
                    value={manualProfileId}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setManualProfileId(pid);
                      const prof = profileById.get(pid);
                      if (prof) {
                        if (!manualAppId.trim()) setManualAppId(String(prof.appId));
                        if (manualGameRoot.trim()) {
                          setManualModDir(joinWinPath(manualGameRoot.trim(), prof.modSubpath));
                        }
                      }
                    }}
                  >
                    {sortedProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.appId})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'end' }}>
                <div className="field">
                  <label className="field-label">{t.games.gameRootLabel}</label>
                  <input
                    type="text"
                    className="input font-mono"
                    value={manualGameRoot}
                    onChange={(e) => setManualGameRoot(e.target.value)}
                  />
                </div>
                <button type="button" className="btn" onClick={handleBrowseManualRoot}>
                  {t.app.browseFolder}
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'end' }}>
                <div className="field">
                  <label className="field-label">{t.games.modDirLabel}</label>
                  <input
                    type="text"
                    className="input font-mono"
                    value={manualModDir}
                    onChange={(e) => setManualModDir(e.target.value)}
                  />
                </div>
                <button type="button" className="btn" onClick={handleBrowseManualModDir}>
                  {t.app.browseFolder}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setManualOpen(false)}>
                  {t.app.cancel}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={savingMapping}
                  onClick={handleSaveManualMapping}
                >
                  {t.app.save}
                </button>
              </div>
            </motion.div>
          )}
          </AnimatePresence>

          {appMappings.length === 0 ? (
            <div className="setting-group glass-spotlight" onMouseMove={handleGlassSpotlightMove}>
              <div className="text-muted" style={{ padding: '18px', fontSize: 12.5 }}>
                {t.games.mappingsEmpty}
              </div>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t.games.appIdLabel}</th>
                    <th>{t.games.profileLabel}</th>
                    <th>{t.games.gameRootLabel}</th>
                    <th>{t.games.modDirLabel}</th>
                    <th style={{ textAlign: 'right' }}>{t.library.colActions}</th>
                  </tr>
                </thead>
                <tbody>
                  {appMappings.map((mapping) => {
                    const prof = profileById.get(mapping.profileId);
                    const hasStaged = stagedUnmappedSet.has(mapping.appId);
                    return (
                      <tr key={mapping.appId}>
                        <td className="font-mono">{mapping.appId}</td>
                        <td>
                          <div style={{ fontWeight: 500 }}>{prof?.name ?? mapping.profileId}</div>
                          <div className="font-mono text-muted" style={{ fontSize: 11 }}>
                            {mapping.profileId} · {mapping.detectedBy}
                          </div>
                        </td>
                        <td className="font-mono text-secondary" style={{ maxWidth: 210 }}>
                          <div className="truncate" title={mapping.gameRoot}>
                            {mapping.gameRoot}
                          </div>
                        </td>
                        <td className="font-mono text-secondary" style={{ maxWidth: 210 }}>
                          <div className="truncate" title={mapping.modDir}>
                            {mapping.modDir}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            {hasStaged && (
                              <button
                                type="button"
                                className="btn btn-xs btn-primary"
                                onClick={() =>
                                  onInstallStagedForApp(mapping.appId).catch((err) =>
                                    onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err)),
                                  )
                                }
                              >
                                {formatTemplate(t.games.installStagedBtn, { appId: mapping.appId })}
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-xs"
                              disabled={scanningAppId !== null}
                              onClick={() => void handleScanMappedMods(mapping.appId)}
                            >
                              {scanningAppId === mapping.appId ? (
                                <Loader2 size={11.5} className="spin" />
                              ) : (
                                <FolderSearch size={11.5} />
                              )}
                              <span>{t.games.scanExistingModsBtn}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs btn-icon btn-ghost"
                              title={t.app.openFolder}
                              onClick={() =>
                                openDirectoryPath(mapping.modDir).catch((err) =>
                                  onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err)),
                                )
                              }
                            >
                              <FolderOpen size={13} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs"
                              onClick={() => openEditMapping(mapping)}
                            >
                              <Edit3 size={11.5} />
                              <span>{t.app.edit}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs btn-danger"
                              onClick={() => setConfirmDeleteMapping(mapping)}
                            >
                              <Trash2 size={11.5} />
                              <span>{t.app.delete}</span>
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
        </div>
      </section>

      {/* Delete Mapping Confirmation */}
      {confirmDeleteMapping && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-panel modal-sm">
            <div className="modal-header">
              <h2 className="modal-title">{t.app.delete}</h2>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setConfirmDeleteMapping(null)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0 }}>
                {formatTemplate(t.games.deleteMappingConfirm, { appId: confirmDeleteMapping.appId })}
              </p>
              <div className="font-mono text-muted" style={{ fontSize: 11.5 }}>
                {confirmDeleteMapping.modDir}
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setConfirmDeleteMapping(null)}>
                {t.app.cancel}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={async () => {
                  try {
                    await onDeleteMapping(confirmDeleteMapping.appId);
                    setConfirmDeleteMapping(null);
                  } catch (err) {
                    onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
                  }
                }}
              >
                {t.app.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
