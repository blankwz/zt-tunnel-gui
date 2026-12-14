import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppConfig,
  BinaryStatus,
  DEFAULT_CONFIG,
  DownloadProgress,
  ErrorHint,
  LogEntry,
  TargetScheme,
  TransportProtocol,
  TunnelMode,
  TunnelStatus,
} from './types';
import { backend } from './wailsBridge';

const MAX_UI_LOGS = 500;
const ZT_DASHBOARD_URL = 'https://one.dash.cloudflare.com/';
const ZT_DOCS_URL =
  'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/';

function formatDuration(startedAt: number, now: number): string {
  if (!startedAt || now < startedAt) return '00:00:00';
  const totalSec = Math.floor((now - startedAt) / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function buildFullUrl(baseUrl: string, suffix: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cleanSuffix = suffix.trim();
  if (!cleanBase || !cleanSuffix) return cleanBase;
  if (
    cleanSuffix.startsWith('/') ||
    cleanSuffix.startsWith('?') ||
    cleanSuffix.startsWith('#')
  ) {
    return `${cleanBase}${cleanSuffix}`;
  }
  return `${cleanBase}/${cleanSuffix}`;
}

/**
 * Extracts raw eyJ... token even if the user pastes the whole Cloudflare install command
 * (e.g. `cloudflared.exe service install eyJh...` or `cloudflared tunnel run --token eyJh...`).
 */
function extractTokenFromInput(raw: string): { token: string; extracted: boolean } {
  const trimmed = raw.trim();
  if (!trimmed || !/\s/.test(trimmed)) {
    return { token: trimmed.replace(/^["']|["']$/g, ''), extracted: false };
  }
  const parts = trimmed.split(/\s+/);
  for (let i = 0; i < parts.length; i++) {
    const clean = parts[i].replace(/^["']|["']$/g, '');
    if (clean.startsWith('eyJ') && clean.length > 20) {
      return { token: clean, extracted: true };
    }
    if ((clean === '--token' || clean === 'install') && i + 1 < parts.length) {
      const next = parts[i + 1].replace(/^["']|["']$/g, '');
      if (next && !next.startsWith('-')) {
        return { token: next, extracted: true };
      }
    }
  }
  return { token: trimmed, extracted: false };
}

function SelectChevron() {
  return (
    <svg
      className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 8l4 4 4-4" />
    </svg>
  );
}

export default function App() {
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [binStatus, setBinStatus] = useState<BinaryStatus | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<TunnelStatus>({
    state: 'stopped',
    mode: 'quick',
    publicUrl: '',
    startedAt: 0,
    error: '',
    errorHint: null,
    pid: 0,
  });

  const [downloading, setDownloading] = useState(false);
  const [dlProgress, setDlProgress] = useState<DownloadProgress | null>(null);
  const [actionError, setActionError] = useState('');
  const [dismissedHintCode, setDismissedHintCode] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [tokenAutoExtracted, setTokenAutoExtracted] = useState(false);
  // Keep Zero Trust guide open by default; never auto-close on paste or tunnel start.
  const [ztGuideOpen, setZtGuideOpen] = useState(false);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const [copiedBase, setCopiedBase] = useState(false);
  const [copiedFull, setCopiedFull] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [cfg, bin, st, initialLogs] = await Promise.all([
          backend.getConfig(),
          backend.getBinaryStatus(),
          backend.getTunnelStatus(),
          backend.getLogs(),
        ]);
        if (!mounted) return;
        setConfig(cfg);
        setBinStatus(bin);
        setTunnelStatus(st);
        setLogs(initialLogs.slice(-MAX_UI_LOGS));
      } catch (err) {
        if (mounted) {
          setActionError(String(err));
        }
      }
    })();

    const offStatus = backend.onEvent<TunnelStatus>('tunnel:status', (st) => {
      setTunnelStatus(st);
      if (st.errorHint?.code) {
        setDismissedHintCode('');
      }
      if (st.error && !st.errorHint) {
        setActionError(st.error);
      } else if (st.state === 'running') {
        setActionError('');
      }
    });

    const offUrl = backend.onEvent<string>('tunnel:url', (url) => {
      setTunnelStatus((prev) => ({
        ...prev,
        publicUrl: url,
        state: 'running',
        error: '',
        errorHint: null,
      }));
      setActionError('');
    });

    const offLog = backend.onEvent<LogEntry>('tunnel:log', (entry) => {
      setLogs((prev) => {
        const next = [...prev, entry];
        return next.length > MAX_UI_LOGS ? next.slice(next.length - MAX_UI_LOGS) : next;
      });
    });

    const offDl = backend.onEvent<DownloadProgress>('downloader:progress', (p) => {
      setDlProgress(p);
      if (p.status === 'done' || p.status === 'error') {
        setDownloading(false);
      }
    });

    return () => {
      mounted = false;
      offStatus();
      offUrl();
      offLog();
      offDl();
    };
  }, []);

  useEffect(() => {
    if (tunnelStatus.state !== 'running' && tunnelStatus.state !== 'starting') {
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [tunnelStatus.state]);

  useEffect(() => {
    if (logsOpen) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, logsOpen]);

  const isActive = tunnelStatus.state === 'running' || tunnelStatus.state === 'starting';

  const fullUrl = useMemo(
    () => buildFullUrl(tunnelStatus.publicUrl, config.pathSuffix),
    [tunnelStatus.publicUrl, config.pathSuffix]
  );

  const activeHint: ErrorHint | null =
    tunnelStatus.errorHint && tunnelStatus.errorHint.code !== dismissedHintCode
      ? tunnelStatus.errorHint
      : null;

  const updateConfig = (patch: Partial<AppConfig>, persistNow = false) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      if (persistNow) {
        backend.saveConfig(next).catch((err) => setActionError(String(err)));
      }
      return next;
    });
  };

  const handleTokenChange = (raw: string) => {
    const { token, extracted } = extractTokenFromInput(raw);
    updateConfig({ token }, extracted);
    if (extracted) {
      setTokenAutoExtracted(true);
      setTimeout(() => setTokenAutoExtracted(false), 2600);
    }
  };

  const handleQuickFix = (quickFix: ErrorHint['quickFix']) => {
    if (!quickFix) return;
    if (quickFix === 'switch_zerotrust') {
      updateConfig({ mode: 'zerotrust' }, true);
      setZtGuideOpen(true);
      setDismissedHintCode(activeHint?.code ?? '');
    } else if (quickFix === 'switch_http2') {
      updateConfig({ protocol: 'http2' }, true);
      setAdvancedOpen(true);
      setDismissedHintCode(activeHint?.code ?? '');
    } else if (quickFix === 'enable_no_tls_verify') {
      updateConfig({ noTlsVerify: true }, true);
      setAdvancedOpen(true);
      setDismissedHintCode(activeHint?.code ?? '');
    }
  };

  const handleDownload = async () => {
    if (downloading) return;
    setActionError('');
    setDownloading(true);
    setDlProgress({
      downloaded: 0,
      total: 0,
      percent: 0,
      status: 'downloading',
      message: '正在连接 GitHub Releases...',
    });
    try {
      const status = await backend.downloadCloudflared();
      setBinStatus(status);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setDownloading(false);
    }
  };

  const handleToggleTunnel = async () => {
    setActionError('');
    setDismissedHintCode('');
    if (isActive) {
      try {
        const st = await backend.stopTunnel();
        setTunnelStatus(st);
      } catch (err) {
        setActionError(String(err));
      }
      return;
    }

    if (!binStatus?.installed) {
      setActionError('未检测到 cloudflared.exe，请先点击上方按钮一键下载。');
      return;
    }

    try {
      const st = await backend.startTunnel(config);
      setTunnelStatus(st);
    } catch (err) {
      setActionError(String(err));
    }
  };

  const handleCopy = async (text: string, which: 'base' | 'full' | 'logs') => {
    if (!text) return;
    await backend.copyText(text);
    if (which === 'base') {
      setCopiedBase(true);
      setTimeout(() => setCopiedBase(false), 1600);
    } else if (which === 'full') {
      setCopiedFull(true);
      setTimeout(() => setCopiedFull(false), 1600);
    } else {
      setCopiedLogs(true);
      setTimeout(() => setCopiedLogs(false), 1600);
    }
  };

  const handleClearLogs = async () => {
    await backend.clearLogs();
    setLogs([]);
  };

  const statusMeta = useMemo(() => {
    switch (tunnelStatus.state) {
      case 'running':
        return { label: '运行中', dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]' };
      case 'starting':
        return { label: '启动中', dot: 'bg-amber-400 animate-pulse' };
      case 'error':
        return { label: '异常', dot: 'bg-rose-500' };
      default:
        return { label: '未运行', dot: 'bg-slate-500' };
    }
  }, [tunnelStatus.state]);

  return (
    <div className="min-h-full bg-slate-950 text-slate-100 flex flex-col text-sm">
      {/* 1. Top Status Bar */}
      <header className="px-4 py-3 border-b border-slate-800/80 bg-slate-900/70 backdrop-blur flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-500 to-emerald-500 p-[2px] shadow-sm shrink-0">
            <div className="w-full h-full rounded-[6px] bg-slate-950 flex items-center justify-center">
              <svg className="w-4 h-4 text-sky-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 19V7m0 0l-4.5 4.5M12 7l4.5 4.5M5 17a7 7 0 0114 0" />
              </svg>
            </div>
          </div>
          <span className="font-semibold text-sm tracking-tight text-slate-100 truncate">
            ZT Tunnel
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            title={
              binStatus?.installed
                ? `已就绪: ${binStatus.path}（点击更新）`
                : `未下载（点击自动下载到 ${binStatus?.targetPath ?? ''}）`
            }
            className={`px-2.5 py-1 rounded-full text-xs font-medium border transition flex items-center gap-1.5 ${
              binStatus?.installed
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                : 'bg-amber-500/15 text-amber-300 border-amber-500/40 hover:bg-amber-500/25'
            } disabled:opacity-60`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                downloading
                  ? 'bg-sky-400 animate-ping'
                  : binStatus?.installed
                  ? 'bg-emerald-400'
                  : 'bg-amber-400'
              }`}
            />
            {downloading
              ? `下载 ${Math.round(dlProgress?.percent ?? 0)}%`
              : binStatus?.installed
              ? 'cloudflared 已就绪'
              : '未下载 · 点击获取'}
          </button>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800/80 border border-slate-700/70 text-xs text-slate-300">
            <span className={`w-2 h-2 rounded-full ${statusMeta.dot}`} />
            <span>{statusMeta.label}</span>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
        {/* Missing binary / Download Progress Banner */}
        {(!binStatus?.installed || downloading) && (
          <section className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs text-amber-200 font-medium">
                {downloading
                  ? dlProgress?.message || '正在下载 cloudflared.exe...'
                  : '未检测到 cloudflared.exe，需下载官方组件'}
              </div>
              {!downloading && (
                <button
                  type="button"
                  onClick={handleDownload}
                  className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold transition shrink-0"
                >
                  一键下载
                </button>
              )}
            </div>

            {downloading && (
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-150"
                  style={{ width: `${Math.max(4, Math.min(100, dlProgress?.percent ?? 0))}%` }}
                />
              </div>
            )}

            {!downloading && binStatus?.targetPath && (
              <p className="text-xs text-amber-200/75 break-all leading-relaxed">
                若网络受限，可手动放置到：<code className="font-mono text-amber-100">{binStatus.targetPath}</code>
              </p>
            )}
          </section>
        )}

        {/* Structured Diagnostic Error Card */}
        {activeHint && (
          <section className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-rose-200 flex items-center gap-1.5">
                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-rose-400" />
                  {activeHint.title}
                </div>
                <p className="text-xs text-rose-100/80 leading-relaxed">
                  {activeHint.detail}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDismissedHintCode(activeHint.code)}
                className="text-rose-300 hover:text-white shrink-0 text-sm leading-none px-1"
                aria-label="关闭诊断提示"
              >
                ×
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {activeHint.quickFix === 'switch_zerotrust' && (
                <button
                  type="button"
                  onClick={() => handleQuickFix('switch_zerotrust')}
                  className="px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold transition"
                >
                  切换到 Zero Trust 固定域名
                </button>
              )}
              {activeHint.quickFix === 'switch_http2' && (
                <button
                  type="button"
                  onClick={() => handleQuickFix('switch_http2')}
                  className="px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold transition"
                >
                  一键切换为 http2 协议
                </button>
              )}
              {activeHint.quickFix === 'enable_no_tls_verify' && (
                <button
                  type="button"
                  onClick={() => handleQuickFix('enable_no_tls_verify')}
                  className="px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold transition"
                >
                  开启跳过 TLS 校验
                </button>
              )}
              {activeHint.docUrl && (
                <button
                  type="button"
                  onClick={() => backend.openURL(activeHint.docUrl!)}
                  className="px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-200 border border-slate-700 text-xs transition"
                >
                  {activeHint.docTitle || '查看官方文档'} ↗
                </button>
              )}
              <button
                type="button"
                onClick={() => setLogsOpen(true)}
                className="px-2 py-1 rounded-lg text-xs text-rose-200/80 hover:text-white transition"
              >
                查看日志
              </button>
            </div>
          </section>
        )}

        {/* Generic Action Error Alert */}
        {actionError && !activeHint && (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-start justify-between gap-2">
            <span className="break-all leading-relaxed">{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError('')}
              className="text-rose-300 hover:text-white shrink-0 font-bold"
              aria-label="关闭错误提示"
            >
              ×
            </button>
          </div>
        )}

        {/* 2. Core Input Card */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 space-y-3.5 shadow-sm">
          {/* Segmented Mode Switch */}
          <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-950/90 border border-slate-800">
            {(
              [
                { id: 'quick', label: '快速隧道（免账号）' },
                { id: 'zerotrust', label: 'Zero Trust（固定域名）' },
              ] as { id: TunnelMode; label: string }[]
            ).map((tab) => {
              const selected = config.mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  disabled={isActive}
                  onClick={() => updateConfig({ mode: tab.id }, true)}
                  className={`h-8 px-2 rounded-lg text-xs font-medium transition ${
                    selected
                      ? 'bg-sky-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  } disabled:opacity-60`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Mode-specific inputs */}
          {config.mode === 'quick' ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-[88px_1fr_96px] gap-2 items-end">
                <div className="space-y-1">
                  <label className="block text-xs text-slate-400">协议</label>
                  <div className="relative">
                    <select
                      aria-label="协议"
                      disabled={isActive}
                      value={config.scheme}
                      onChange={(e) =>
                        updateConfig({ scheme: e.target.value as TargetScheme }, true)
                      }
                      className="w-full h-10 appearance-none rounded-xl bg-slate-950 border border-slate-700/80 pl-3 pr-7 text-sm font-mono text-slate-100 focus:outline-none focus:border-sky-500 disabled:opacity-60 cursor-pointer"
                    >
                      <option value="http">http</option>
                      <option value="https">https</option>
                    </select>
                    <SelectChevron />
                  </div>
                </div>

                <div className="space-y-1 min-w-0">
                  <label className="block text-xs text-slate-400">本地主机</label>
                  <input
                    type="text"
                    aria-label="目标主机"
                    disabled={isActive}
                    value={config.host}
                    onChange={(e) => updateConfig({ host: e.target.value })}
                    onBlur={() => backend.saveConfig(config).catch(() => {})}
                    placeholder="127.0.0.1"
                    className="w-full h-10 rounded-xl bg-slate-950 border border-slate-700/80 px-3 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-500 disabled:opacity-60"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs text-slate-400">端口</label>
                  <input
                    type="number"
                    aria-label="端口号"
                    disabled={isActive}
                    min={1}
                    max={65535}
                    value={config.port || ''}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      updateConfig({ port: Number.isNaN(v) ? 0 : v });
                    }}
                    onBlur={() => backend.saveConfig(config).catch(() => {})}
                    placeholder="8787"
                    className="w-full h-10 rounded-xl bg-slate-950 border border-sky-500/60 px-2.5 text-sm font-mono font-semibold text-center text-sky-300 placeholder:text-slate-600 focus:outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-500/20 disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-slate-400 px-0.5">
                <span className="truncate">
                  目标：
                  <code className="font-mono text-slate-300">
                    {config.scheme}://{config.host || '127.0.0.1'}:{config.port || 8787}
                  </code>
                </span>
                {config.rewriteHostHeader && (
                  <span className="text-sky-400 shrink-0">Host 重写已开</span>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="text-xs text-slate-300 font-medium">
                  Tunnel Token
                </label>
                <div className="flex items-center gap-2">
                  {tokenAutoExtracted && (
                    <span className="text-xs text-emerald-400">✓ 已自动提取 Token</span>
                  )}
                  <button
                    type="button"
                    onClick={() => setZtGuideOpen((v) => !v)}
                    className="text-xs text-sky-400 hover:text-sky-300 transition"
                  >
                    {ztGuideOpen ? '收起使用指引 ▲' : '展开使用指引 ▼'}
                  </button>
                </div>
              </div>

              <div className="relative">
                <input
                  type={showToken ? 'text' : 'password'}
                  disabled={isActive}
                  value={config.token}
                  onChange={(e) => handleTokenChange(e.target.value)}
                  onBlur={() => backend.saveConfig(config).catch(() => {})}
                  placeholder="粘贴 eyJ... Token 或整条 cloudflared install 命令"
                  className="w-full h-10 rounded-xl bg-slate-950 border border-slate-700/80 pl-3 pr-14 text-sm font-mono text-slate-100 placeholder:text-slate-600 placeholder:text-xs focus:outline-none focus:border-sky-500 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-200"
                >
                  {showToken ? '隐藏' : '显示'}
                </button>
              </div>

              {/* Detailed Zero Trust Guide (stays open unless user manually collapses) */}
              {ztGuideOpen && (
                <div className="rounded-xl border border-sky-500/25 bg-sky-500/5 p-3 space-y-2.5 text-xs text-slate-300">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sky-300">Zero Trust 固定域名配置流程</span>
                    <button
                      type="button"
                      onClick={() => backend.openURL(ZT_DASHBOARD_URL)}
                      className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium transition shrink-0"
                    >
                      打开 Zero Trust 控制台 ↗
                    </button>
                  </div>

                  <ol className="space-y-2 text-slate-400 leading-relaxed">
                    <li>
                      <span className="text-sky-300 font-medium">1. 创建隧道：</span>
                      登录控制台后，左侧进入{' '}
                      <span className="text-slate-200">Networks → Connectors / Tunnels</span>，点击{' '}
                      <span className="text-slate-200">Create a tunnel</span>，选择{' '}
                      <span className="text-slate-200">Cloudflared</span>，填写名称并保存。
                    </li>
                    <li>
                      <span className="text-sky-300 font-medium">2. 获取 Token 并启动：</span>
                      在连接器安装页复制{' '}
                      <code className="font-mono text-sky-300">eyJ...</code> Token（或直接粘贴整条{' '}
                      <code className="font-mono text-slate-200">cloudflared.exe service install ...</code>{' '}
                      命令到上方输入框），然后点击下方「启动隧道」。
                    </li>
                    <li>
                      <span className="text-sky-300 font-medium">3. 添加路由（关键）：</span>
                      隧道显示连接后，在控制台点{' '}
                      <span className="text-slate-200">Next</span>（或进入隧道详情{' '}
                      <span className="text-slate-200">Published application routes → Add a route</span>）：
                      <div className="mt-1 pl-3 border-l-2 border-sky-500/30 space-y-0.5 text-slate-400">
                        <div>
                          • <span className="text-slate-200">Subdomain / Domain</span>：填写子域（如 <code className="font-mono text-slate-200">mcp</code>）并选择托管在 Cloudflare 的域名；
                        </div>
                        <div>
                          • <span className="text-slate-200">Service</span>：Type 选 <code className="font-mono text-slate-200">HTTP</code>，URL 填 <code className="font-mono text-slate-200">127.0.0.1:8787</code>（本地实际端口）。
                        </div>
                      </div>
                    </li>
                  </ol>

                  <div className="pt-0.5 flex items-center justify-between text-slate-400 border-t border-sky-500/15">
                    <span className="text-xs text-slate-400">提示：本地端口在控制台第 3 步的路由中设置</span>
                    <button
                      type="button"
                      onClick={() => backend.openURL(ZT_DOCS_URL)}
                      className="text-xs text-sky-400 hover:text-sky-300 transition shrink-0"
                    >
                      官方图文教程 ↗
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* 3. Large Centered Start / Stop Button */}
        <section className="flex flex-col items-center py-0.5">
          <button
            type="button"
            onClick={handleToggleTunnel}
            disabled={downloading}
            className={`w-full h-12 rounded-2xl font-semibold text-sm tracking-wide transition-all flex items-center justify-center gap-2.5 shadow-lg active:scale-[0.99] disabled:opacity-50 ${
              tunnelStatus.state === 'running'
                ? 'bg-gradient-to-r from-rose-600 to-red-600 hover:from-rose-500 hover:to-red-500 text-white btn-breathing-red'
                : tunnelStatus.state === 'starting'
                ? 'bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950'
                : 'bg-gradient-to-r from-sky-500 to-emerald-500 hover:from-sky-400 hover:to-emerald-400 text-slate-950 shadow-sky-500/20'
            }`}
          >
            {tunnelStatus.state === 'running' ? (
              <>
                <span className="w-2.5 h-2.5 rounded-sm bg-white" />
                <span>停止隧道</span>
                <span className="ml-1 px-2 py-0.5 rounded-md bg-black/25 text-xs font-mono">
                  {formatDuration(tunnelStatus.startedAt, now)}
                </span>
              </>
            ) : tunnelStatus.state === 'starting' ? (
              <>
                <span className="w-4 h-4 border-2 border-slate-950/30 border-t-slate-950 rounded-full animate-spin" />
                <span>正在建立隧道（点击取消）</span>
              </>
            ) : (
              <>
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
                <span>启动隧道</span>
              </>
            )}
          </button>
        </section>

        {/* 4. Generated Public URL Highlight Card */}
        {tunnelStatus.state === 'running' && (
          <section className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 space-y-3 shadow-sm">
            {tunnelStatus.publicUrl ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-emerald-300">
                    公网 HTTPS 地址已就绪
                  </span>
                  <span className="text-xs text-emerald-300/70 font-mono">
                    PID {tunnelStatus.pid}
                  </span>
                </div>

                <div className="rounded-xl bg-slate-950/90 border border-emerald-500/30 px-3 py-2.5 font-mono text-sm font-semibold text-emerald-300 break-all select-all">
                  {tunnelStatus.publicUrl}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopy(tunnelStatus.publicUrl, 'base')}
                    className="h-9 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold transition"
                  >
                    {copiedBase ? '✓ 已复制 URL' : '一键复制 URL'}
                  </button>
                  <button
                    type="button"
                    onClick={() => backend.openURL(fullUrl || tunnelStatus.publicUrl)}
                    className="h-9 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium border border-slate-700 transition"
                  >
                    浏览器打开 ↗
                  </button>
                </div>

                <div className="pt-1.5 border-t border-emerald-500/20 flex items-center gap-2">
                  <input
                    type="text"
                    value={config.pathSuffix}
                    onChange={(e) => updateConfig({ pathSuffix: e.target.value })}
                    onBlur={() => backend.saveConfig(config).catch(() => {})}
                    placeholder="路径后缀（可选，如 /mcp）"
                    className="flex-1 min-w-0 h-9 rounded-xl bg-slate-950/80 border border-slate-700/80 px-3 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                  />
                  <button
                    type="button"
                    disabled={!config.pathSuffix.trim()}
                    onClick={() => handleCopy(fullUrl, 'full')}
                    className="h-9 px-3 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/30 text-xs font-medium transition disabled:opacity-40 shrink-0"
                  >
                    {copiedFull ? '✓ 已复制' : '复制完整地址'}
                  </button>
                </div>
              </>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-emerald-300">
                    Zero Trust 隧道已连接（PID {tunnelStatus.pid}）
                  </div>
                  <div className="text-xs text-emerald-200/75 mt-0.5">
                    若尚未添加路由，请按上方第 3 步在控制台绑定域名与本地端口
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => backend.openURL(ZT_DASHBOARD_URL)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-emerald-200 border border-emerald-500/30 text-xs shrink-0 transition"
                >
                  去添加路由 ↗
                </button>
              </div>
            )}
          </section>
        )}

        {/* 5. Collapsible Advanced Config Drawer */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-300 hover:bg-slate-800/40 transition"
          >
            <span>高级配置</span>
            <span className="text-slate-500">{advancedOpen ? '▲ 收起' : '▼ 展开'}</span>
          </button>

          {advancedOpen && (
            <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-800/80 space-y-3 text-xs">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-slate-200 font-medium">重写 HTTP Host 头（快速隧道）</div>
                  <div className="text-slate-500 mt-0.5">
                    附加 --http-host-header，兼容防 DNS Rebinding 的本地服务（如 MCP）
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={isActive}
                  checked={config.rewriteHostHeader}
                  onChange={(e) =>
                    updateConfig({ rewriteHostHeader: e.target.checked }, true)
                  }
                  className="w-4 h-4 accent-sky-500 rounded shrink-0"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-slate-200 font-medium">跳过本地 TLS 证书校验（快速隧道）</div>
                  <div className="text-slate-500 mt-0.5">
                    附加 --no-tls-verify（本机自签 HTTPS 服务可用）
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={isActive}
                  checked={config.noTlsVerify}
                  onChange={(e) => updateConfig({ noTlsVerify: e.target.checked }, true)}
                  className="w-4 h-4 accent-sky-500 rounded shrink-0"
                />
              </label>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-slate-200 font-medium">传输协议</div>
                  <div className="text-slate-500 mt-0.5">
                    受限网络下可切换 http2 提升稳定性
                  </div>
                </div>
                <div className="relative w-24 shrink-0">
                  <select
                    disabled={isActive}
                    value={config.protocol}
                    onChange={(e) =>
                      updateConfig({ protocol: e.target.value as TransportProtocol }, true)
                    }
                    className="w-full h-8 appearance-none rounded-lg bg-slate-950 border border-slate-700 pl-2.5 pr-7 text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500 disabled:opacity-60 cursor-pointer"
                  >
                    <option value="auto">auto</option>
                    <option value="http2">http2</option>
                    <option value="quic">quic</option>
                  </select>
                  <SelectChevron />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-slate-200 font-medium">自定义额外 CLI 参数</label>
                <input
                  type="text"
                  disabled={isActive}
                  value={config.extraArgs}
                  onChange={(e) => updateConfig({ extraArgs: e.target.value })}
                  onBlur={() => backend.saveConfig(config).catch(() => {})}
                  placeholder="例如：--loglevel debug --edge-ip-version 4"
                  className="w-full h-9 rounded-lg bg-slate-950 border border-slate-700/80 px-3 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-500 disabled:opacity-60"
                />
              </div>

              <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-slate-300">关闭窗口时最小化到 Windows 系统托盘</span>
                  <input
                    type="checkbox"
                    checked={config.minimizeToTray}
                    onChange={(e) =>
                      updateConfig({ minimizeToTray: e.target.checked }, true)
                    }
                    className="w-4 h-4 accent-sky-500 rounded shrink-0"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-slate-300">Windows 开机自动启动</span>
                  <input
                    type="checkbox"
                    checked={config.autoStart}
                    onChange={(e) => updateConfig({ autoStart: e.target.checked }, true)}
                    className="w-4 h-4 accent-sky-500 rounded shrink-0"
                  />
                </label>
              </div>
            </div>
          )}
        </section>

        {/* 6. Collapsible Run Logs Drawer */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <div className="px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-300">
            <button
              type="button"
              onClick={() => setLogsOpen((v) => !v)}
              className="flex-1 text-left flex items-center gap-2 hover:text-white transition"
            >
              <span>运行日志</span>
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-xs font-mono text-slate-400">
                {logs.length}
              </span>
            </button>

            <div className="flex items-center gap-2">
              {logsOpen && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        logs.map((l) => `[${l.timestamp}] [${l.stream}] ${l.line}`).join('\n'),
                        'logs'
                      )
                    }
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 transition"
                  >
                    {copiedLogs ? '已复制' : '复制日志'}
                  </button>
                  <button
                    type="button"
                    onClick={handleClearLogs}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 transition"
                  >
                    清空
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setLogsOpen((v) => !v)}
                className="text-slate-500 hover:text-slate-300"
              >
                {logsOpen ? '▲ 收起' : '▼ 展开'}
              </button>
            </div>
          </div>

          {logsOpen && (
            <div className="h-44 overflow-y-auto border-t border-slate-800/80 bg-slate-950 p-2.5 font-mono text-xs leading-relaxed space-y-0.5">
              {logs.length === 0 ? (
                <div className="text-slate-600 text-center py-8">暂无日志输出</div>
              ) : (
                logs.map((entry, idx) => (
                  <div key={`${entry.timestamp}-${idx}`} className="break-all">
                    <span className="text-slate-600 mr-1.5">{entry.timestamp}</span>
                    <span
                      className={
                        entry.stream === 'system'
                          ? 'text-sky-400'
                          : entry.line.includes('ERR') || entry.line.includes('error') || entry.line.includes('failed')
                          ? 'text-rose-400'
                          : 'text-slate-300'
                      }
                    >
                      {entry.line}
                    </span>
                  </div>
                ))
              )}
              <div ref={logEndRef} />
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
