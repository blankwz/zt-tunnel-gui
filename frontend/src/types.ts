export type TunnelMode = 'quick' | 'zerotrust';
export type TargetScheme = 'http' | 'https';
export type TransportProtocol = 'auto' | 'http2' | 'quic';
export type TunnelState = 'stopped' | 'starting' | 'running' | 'error';

export interface AppConfig {
  mode: TunnelMode;
  host: string;
  port: number;
  scheme: TargetScheme;
  token: string;
  pathSuffix: string;
  rewriteHostHeader: boolean;
  noTlsVerify: boolean;
  protocol: TransportProtocol;
  extraArgs: string;
  minimizeToTray: boolean;
  autoStart: boolean;
}

export interface BinaryStatus {
  installed: boolean;
  path: string;
  targetDir: string;
  targetPath: string;
  arch: string;
  version: string;
}

export interface DownloadProgress {
  downloaded: number;
  total: number;
  percent: number;
  status: 'downloading' | 'done' | 'error';
  message: string;
}

export interface ErrorHint {
  code: string;
  title: string;
  detail: string;
  quickFix?: 'switch_zerotrust' | 'switch_http2' | 'enable_no_tls_verify' | '';
  docTitle?: string;
  docUrl?: string;
}

export interface TunnelStatus {
  state: TunnelState;
  mode: TunnelMode;
  publicUrl: string;
  startedAt: number;
  error: string;
  errorHint?: ErrorHint | null;
  pid: number;
}

export interface LogEntry {
  timestamp: string;
  stream: 'stdout' | 'stderr' | 'system';
  line: string;
}

export const DEFAULT_CONFIG: AppConfig = {
  mode: 'quick',
  host: '127.0.0.1',
  port: 8787,
  scheme: 'http',
  token: '',
  pathSuffix: '',
  rewriteHostHeader: true,
  noTlsVerify: false,
  protocol: 'auto',
  extraArgs: '',
  minimizeToTray: false,
  autoStart: false,
};
