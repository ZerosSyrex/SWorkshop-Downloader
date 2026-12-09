import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDownToLine,
  Cpu,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Sliders,
  Sparkles,
} from 'lucide-react';
import { formatTemplate, useI18n } from '../i18n';
import { SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';
import { useTheme } from '../lib/theme';
import { GITHUB_RELEASES_URL, GITHUB_REPO_SLUG } from '../lib/updater';
import { formatBytes, formatErrorMessage, openDirectoryPath, openExternalUrl, pickDirectory } from '../lib/tauri';
import type { AuthMode, Language, SettingsViewProps, UpdateSettingsPayload } from '../types/contracts';

export function SettingsView({
  settings,
  appInfo,
  steamcmdStatus,
  hasActiveDownloads,
  appUpdate,
  onCheckAppUpdate,
  onInstallAppUpdate,
  onUpdateSettings,
  onEnsureSteamcmd,
  onRefreshSteamcmdStatus,
  onNotify,
}: SettingsViewProps) {
  const { lang, setLang, t } = useI18n();
  const { theme, setTheme } = useTheme();

  const [stagingDir, setStagingDir] = useState('');
  const [steamcmdDir, setSteamcmdDir] = useState('');
  const [concurrency, setConcurrency] = useState(3);
  const [clipboardWatch, setClipboardWatch] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>('anonymous');
  const [steamUsername, setSteamUsername] = useState('');
  const [steamWebApiKey, setSteamWebApiKey] = useState('');

  const [saving, setSaving] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setStagingDir(settings.stagingDir);
    setSteamcmdDir(settings.steamcmdDir);
    setConcurrency(settings.concurrency);
    setClipboardWatch(settings.clipboardWatch);
    setAuthMode(settings.authMode);
    setSteamUsername(settings.steamUsername);
    setSteamWebApiKey(settings.steamWebApiKey);
  }, [settings]);

  const buildPayload = (overrideLang?: Language): UpdateSettingsPayload => ({
    stagingDir: stagingDir.trim(),
    steamcmdDir: steamcmdDir.trim(),
    concurrency: Math.min(8, Math.max(1, concurrency)),
    language: overrideLang ?? lang,
    clipboardWatch,
    authMode,
    steamUsername: steamUsername.trim(),
    steamWebApiKey: steamWebApiKey.trim(),
  });

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onUpdateSettings(buildPayload());
      onNotify('success', t.settings.saveSuccess);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleInstantLang = (nextLang: Language) => {
    if (nextLang === lang) return;
    setLang(nextLang);
  };

  const handleBrowseStaging = async () => {
    if (hasActiveDownloads) return;
    try {
      const picked = await pickDirectory(
        t.settings.stagingDirLabel,
        stagingDir || settings?.effectiveStagingDir || undefined,
      );
      if (picked) setStagingDir(picked);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const handleBrowseSteamcmd = async () => {
    if (hasActiveDownloads) return;
    try {
      const picked = await pickDirectory(
        t.settings.steamcmdDirLabel,
        steamcmdDir || settings?.effectiveSteamcmdDir || undefined,
      );
      if (picked) setSteamcmdDir(picked);
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    }
  };

  const handleBootstrap = async () => {
    if (bootstrapping) return;
    setBootstrapping(true);
    try {
      await onEnsureSteamcmd();
    } catch (err) {
      onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err));
    } finally {
      setBootstrapping(false);
    }
  };

  const isPortable = appInfo?.isPortable ?? settings?.isPortable ?? false;
  const dataDir = appInfo?.dataDir ?? settings?.dataDir ?? '--';
  const steamcmdReady = Boolean(steamcmdStatus?.installed && steamcmdStatus?.bootstrapped);

  return (
    <form onSubmit={handleSave} className="page-shell-narrow">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">{t.settings.title}</h1>
          <p className="page-subtitle">{t.settings.subtitle}</p>
        </div>

        <button type="submit" className="btn btn-primary" disabled={saving || !settings}>
          {saving ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
          <span>{saving ? t.settings.savingBtn : t.settings.saveBtn}</span>
        </button>
      </div>

      {/* 1. Runtime & Storage Paths */}
      <section>
        <div className="section-header-bar">
          <span className="section-eyebrow">
            <HardDrive size={13.5} style={{ color: 'var(--accent-steel)' }} />
            <span>{t.settings.modeTitle}</span>
          </span>
          <span className={`badge ${isPortable ? 'badge-accent' : ''}`}>
            {isPortable ? t.app.portable : t.app.standard}
          </span>
        </div>

        <div className="setting-group">
          <div className="setting-row-stack">
            <span className="setting-desc">
              {isPortable ? t.settings.modePortableDesc : t.settings.modeStandardDesc}
            </span>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '140px 1fr auto',
                gap: '8px 12px',
                alignItems: 'center',
                padding: '10px 12px',
                marginTop: 4,
                borderRadius: 'var(--radius-md)',
                backgroundColor: 'var(--bg-obsidian)',
                border: '1px solid var(--border-subtle)',
                fontSize: 12,
              }}
            >
              <span className="text-muted">{t.settings.dataDirLabel}</span>
              <span className="font-mono selectable truncate" title={dataDir}>
                {dataDir}
              </span>
              <button
                type="button"
                className="btn btn-xs"
                disabled={!appInfo?.dataDir && !settings?.dataDir}
                onClick={() =>
                  openDirectoryPath(dataDir).catch((err) =>
                    onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err)),
                  )
                }
              >
                <FolderOpen size={12} />
                <span>{t.app.openFolder}</span>
              </button>

              <span className="text-muted">{t.settings.dbPathLabel}</span>
              <span className="font-mono text-secondary selectable truncate" style={{ gridColumn: 'span 2' }} title={appInfo?.dbPath ?? '--'}>
                {appInfo?.dbPath ?? '--'}
              </span>

              <span className="text-muted">{t.settings.presetsPathLabel}</span>
              <span className="font-mono text-secondary selectable truncate" style={{ gridColumn: 'span 2' }} title={appInfo?.presetsPath ?? '--'}>
                {appInfo?.presetsPath ?? '--'}
              </span>
            </div>

            {hasActiveDownloads && (
              <div className="callout callout-warning" style={{ marginTop: 4 }}>
                <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{t.settings.pathsLockedWarning}</span>
              </div>
            )}
          </div>

          <div className="setting-row-stack">
            <label className="setting-label">{t.settings.stagingDirLabel}</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                className="input font-mono"
                value={stagingDir}
                disabled={hasActiveDownloads}
                onChange={(e) => setStagingDir(e.target.value)}
                placeholder={formatTemplate(t.settings.stagingDirPlaceholder, {
                  defaultDir: settings?.effectiveStagingDir ?? `${dataDir}\\staging`,
                })}
              />
              <button
                type="button"
                className="btn"
                disabled={hasActiveDownloads}
                onClick={handleBrowseStaging}
              >
                {t.app.browseFolder}
              </button>
              {stagingDir && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={hasActiveDownloads}
                  onClick={() => setStagingDir('')}
                >
                  {t.app.cancel}
                </button>
              )}
            </div>
          </div>

          <div className="setting-row-stack">
            <label className="setting-label">{t.settings.steamcmdDirLabel}</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                className="input font-mono"
                value={steamcmdDir}
                disabled={hasActiveDownloads}
                onChange={(e) => setSteamcmdDir(e.target.value)}
                placeholder={formatTemplate(t.settings.steamcmdDirPlaceholder, {
                  defaultDir: settings?.effectiveSteamcmdDir ?? `${dataDir}\\steamcmd`,
                })}
              />
              <button
                type="button"
                className="btn"
                disabled={hasActiveDownloads}
                onClick={handleBrowseSteamcmd}
              >
                {t.app.browseFolder}
              </button>
              {steamcmdDir && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={hasActiveDownloads}
                  onClick={() => setSteamcmdDir('')}
                >
                  {t.app.cancel}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Engine, Concurrency & Language */}
      <section>
        <div className="section-header-bar">
          <span className="section-eyebrow">
            <Sliders size={13.5} style={{ color: 'var(--accent-steel)' }} />
            <span>{t.settings.engineTitle}</span>
          </span>
        </div>

        <div className="setting-group">
          <div className="setting-row-stack">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label className="setting-label">{t.settings.concurrencyLabel}</label>
              <span className="badge badge-accent font-mono">{concurrency}</span>
            </div>
            <input
              type="range"
              min={1}
              max={8}
              step={1}
              value={concurrency}
              onChange={(e) => setConcurrency(Number.parseInt(e.target.value, 10))}
              className="range-slider"
            />
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">{t.settings.clipboardWatchLabel}</span>
              <span className="setting-desc">{t.settings.clipboardWatchHint}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={clipboardWatch}
              aria-label={t.settings.clipboardWatchLabel}
              className={`switch ${clipboardWatch ? 'checked' : ''}`}
              onClick={() => setClipboardWatch((v) => !v)}
            >
              <motion.span
                className="switch-thumb"
                animate={{ x: clipboardWatch ? 17 : 0 }}
                transition={SPRING_SNAPPY}
              />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">{t.settings.themeLabel}</span>
              <span className="setting-desc">{t.settings.themeDesc}</span>
            </div>
            <div className="segmented" role="group">
              <button
                type="button"
                className={`segmented-item ${theme === 'obsidian' ? 'active' : ''}`}
                onClick={() => setTheme('obsidian')}
              >
                {theme === 'obsidian' && (
                  <motion.span
                    layoutId="settings-theme-pill"
                    className="segmented-active-pill"
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className="segmented-item-content">
                  <span className="theme-swatch obsidian" aria-hidden="true" />
                  <span>{t.settings.themeObsidian}</span>
                </span>
              </button>
              <button
                type="button"
                className={`segmented-item ${theme === 'vermilion_alley' ? 'active' : ''}`}
                onClick={() => setTheme('vermilion_alley')}
              >
                {theme === 'vermilion_alley' && (
                  <motion.span
                    layoutId="settings-theme-pill"
                    className="segmented-active-pill"
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className="segmented-item-content">
                  <span className="theme-swatch vermilion" aria-hidden="true" />
                  <span>{t.settings.themeVermilionAlley}</span>
                </span>
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">{t.settings.languageLabel}</span>
            </div>
            <div className="segmented" role="group">
              <button
                type="button"
                className={`segmented-item ${lang === 'en' ? 'active' : ''}`}
                onClick={() => handleInstantLang('en')}
              >
                {lang === 'en' && (
                  <motion.span
                    layoutId="settings-lang-pill"
                    className="segmented-active-pill"
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className="segmented-item-content">English</span>
              </button>
              <button
                type="button"
                className={`segmented-item ${lang === 'vi' ? 'active' : ''}`}
                onClick={() => handleInstantLang('vi')}
              >
                {lang === 'vi' && (
                  <motion.span
                    layoutId="settings-lang-pill"
                    className="segmented-active-pill"
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className="segmented-item-content">Tiếng Việt</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Portable SteamCMD Runtime */}
      <section>
        <div className="section-header-bar">
          <span className="section-eyebrow">
            <Cpu size={13.5} style={{ color: 'var(--accent-steel)' }} />
            <span>{t.settings.steamcmdTitle}</span>
          </span>
          <span className={`badge ${steamcmdReady ? 'badge-success' : 'badge-warning'}`}>
            <span className="status-dot" aria-hidden="true" />
            <span>
              {steamcmdStatus?.bootstrapped
                ? t.settings.steamcmdBootstrapped
                : t.settings.steamcmdNotBootstrapped}
            </span>
          </span>
        </div>

        <div className="setting-group">
          <div className="setting-row" style={{ flexWrap: 'wrap' }}>
            <div className="setting-info" style={{ flex: 1 }}>
              <span className="text-muted" style={{ fontSize: 11 }}>{t.settings.steamcmdExeLabel}</span>
              <span className="font-mono selectable truncate" style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                {steamcmdStatus?.exePath || '--'}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  onRefreshSteamcmdStatus().catch((err) =>
                    onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err)),
                  )
                }
              >
                <RefreshCw size={13} />
                <span>{t.app.refresh}</span>
              </button>

              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={bootstrapping}
                onClick={handleBootstrap}
              >
                {bootstrapping ? <Loader2 size={13} className="spin" /> : <Cpu size={13} />}
                <span>{bootstrapping ? t.settings.bootstrapping : t.settings.bootstrapBtn}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Steam Authentication & API Key */}
      <section>
        <div className="section-header-bar">
          <span className="section-eyebrow">
            <ShieldCheck size={13.5} style={{ color: 'var(--accent-steel)' }} />
            <span>{t.settings.authTitle}</span>
          </span>
        </div>

        <div className="setting-group">
          <div className="setting-row" style={{ flexWrap: 'wrap' }}>
            <div className="setting-info">
              <span className="setting-label">{t.settings.authModeLabel}</span>
            </div>

            <div className="segmented" role="group">
              <button
                type="button"
                className={`segmented-item ${authMode === 'anonymous' ? 'active' : ''}`}
                onClick={() => setAuthMode('anonymous')}
              >
                {authMode === 'anonymous' && (
                  <motion.span
                    layoutId="settings-auth-pill"
                    className="segmented-active-pill"
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className="segmented-item-content">{t.settings.authAnonymous}</span>
              </button>
              <button
                type="button"
                className={`segmented-item ${authMode === 'account' ? 'active' : ''}`}
                onClick={() => setAuthMode('account')}
              >
                {authMode === 'account' && (
                  <motion.span
                    layoutId="settings-auth-pill"
                    className="segmented-active-pill"
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className="segmented-item-content">{t.settings.authAccount}</span>
              </button>
            </div>
          </div>

          <AnimatePresence>
            {authMode === 'account' && (
              <motion.div
                className="setting-row-stack"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={SPRING_SMOOTH}
              >
                <label className="setting-label">{t.settings.steamUsernameLabel}</label>
                <input
                  type="text"
                  className="input font-mono"
                  value={steamUsername}
                  onChange={(e) => setSteamUsername(e.target.value)}
                  placeholder={t.settings.steamUsernamePlaceholder}
                />
              </motion.div>
            )}
          </AnimatePresence>

          <div className="setting-row-stack">
            <div className="callout callout-info">
              <Info size={14} style={{ color: 'var(--accent-steel)', flexShrink: 0, marginTop: 1 }} />
              <span>{t.settings.authSecurityNote}</span>
            </div>
          </div>

          <div className="setting-row-stack">
            <label className="setting-label">{t.settings.apiKeyLabel}</label>
            <input
              type="password"
              className="input font-mono"
              value={steamWebApiKey}
              onChange={(e) => setSteamWebApiKey(e.target.value)}
              placeholder={t.settings.apiKeyPlaceholder}
            />
            <span className="field-hint">{t.settings.apiKeyHint}</span>
          </div>
        </div>
      </section>

      {/* 5. Application Auto-Update (GitHub Releases) */}
      <section>
        <div className="section-header-bar">
          <span className="section-eyebrow">
            <Sparkles size={13.5} style={{ color: 'var(--accent-steel)' }} />
            <span>{t.settings.appUpdateTitle}</span>
          </span>
          <span
            className={`badge ${
              appUpdate.status === 'available' || appUpdate.status === 'downloading' || appUpdate.status === 'installing'
                ? 'badge-accent'
                : appUpdate.status === 'up_to_date'
                  ? 'badge-success'
                  : appUpdate.status === 'error'
                    ? 'badge-danger'
                    : ''
            }`}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>
              {appUpdate.status === 'available' && appUpdate.availableVersion
                ? formatTemplate(t.settings.appUpdateAvailable, { version: appUpdate.availableVersion })
                : appUpdate.status === 'downloading'
                  ? formatTemplate(t.settings.appUpdateDownloading, { percent: appUpdate.percent })
                  : appUpdate.status === 'installing'
                    ? t.settings.appUpdateInstalling
                    : appUpdate.status === 'checking'
                      ? t.settings.appUpdateChecking
                      : appUpdate.status === 'up_to_date'
                        ? t.settings.appUpdateUpToDate
                        : `v${appInfo?.version ?? '0.1.0'}`}
            </span>
          </span>
        </div>

        <div className="setting-group">
          <div className="setting-row" style={{ flexWrap: 'wrap' }}>
            <div className="setting-info" style={{ flex: 1 }}>
              <span className="setting-label">
                {t.settings.appVersionLabel}: <span className="font-mono">v{appInfo?.version ?? '0.1.0'}</span>
              </span>
              <span className="setting-desc font-mono" style={{ fontSize: 11.5 }}>
                github.com/{GITHUB_REPO_SLUG}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  openExternalUrl(GITHUB_RELEASES_URL).catch((err) =>
                    onNotify('error', t.toasts.errorPrefix, formatErrorMessage(err)),
                  )
                }
              >
                <ExternalLink size={13} />
                <span>{t.settings.appUpdateOpenReleases}</span>
              </button>

              <button
                type="button"
                className="btn btn-sm"
                disabled={
                  appUpdate.status === 'checking' ||
                  appUpdate.status === 'downloading' ||
                  appUpdate.status === 'installing'
                }
                onClick={() => {
                  void onCheckAppUpdate();
                }}
              >
                {appUpdate.status === 'checking' ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <RefreshCw size={13} />
                )}
                <span>
                  {appUpdate.status === 'checking'
                    ? t.settings.appUpdateChecking
                    : t.settings.appUpdateCheckBtn}
                </span>
              </button>

              {appUpdate.status === 'available' && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    void onInstallAppUpdate();
                  }}
                >
                  <ArrowDownToLine size={13} />
                  <span>{t.settings.appUpdateInstallBtn}</span>
                </button>
              )}
            </div>
          </div>

          {(appUpdate.status === 'downloading' || appUpdate.status === 'installing') && (
            <div className="setting-row-stack">
              <div className="progress-track">
                <div
                  className="progress-fill active"
                  style={{ width: `${appUpdate.percent}%` }}
                />
              </div>
              <div className="font-mono text-secondary" style={{ fontSize: 11.5 }}>
                {appUpdate.status === 'installing'
                  ? t.settings.appUpdateInstalling
                  : `${formatBytes(appUpdate.downloadedBytes)} / ${
                      appUpdate.totalBytes > 0 ? formatBytes(appUpdate.totalBytes) : '--'
                    } (${appUpdate.percent}%)`}
              </div>
            </div>
          )}

          {appUpdate.releaseNotes && (
            <div className="setting-row-stack">
              <div
                className="selectable text-secondary"
                style={{
                  maxHeight: 130,
                  overflowY: 'auto',
                  padding: '9px 11px',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 12,
                  whiteSpace: 'pre-wrap',
                }}
              >
                {appUpdate.releaseNotes}
              </div>
            </div>
          )}

          {appUpdate.status === 'error' && appUpdate.errorMessage && (
            <div className="setting-row-stack">
              <div className="callout callout-danger font-mono selectable" style={{ wordBreak: 'break-word' }}>
                {appUpdate.errorMessage}
              </div>
            </div>
          )}

          {isPortable && (
            <div className="setting-row-stack">
              <div className="callout callout-info">
                <Info size={14} style={{ color: 'var(--accent-steel)', flexShrink: 0, marginTop: 1 }} />
                <span>{t.settings.appUpdatePortableHint}</span>
              </div>
            </div>
          )}
        </div>
      </section>
    </form>
  );
}
