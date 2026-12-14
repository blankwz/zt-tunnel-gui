import {
  AppConfig,
  BinaryStatus,
  DEFAULT_CONFIG,
  LogEntry,
  TunnelStatus,
} from './types';

interface WailsGoApp {
  GetConfig(): Promise<AppConfig>;
  SaveConfig(cfg: AppConfig): Promise<AppConfig>;
  GetBinaryStatus(): Promise<BinaryStatus>;
  DownloadCloudflared(): Promise<BinaryStatus>;
  StartTunnel(cfg: AppConfig): Promise<TunnelStatus>;
  StopTunnel(): Promise<TunnelStatus>;
  GetTunnelStatus(): Promise<TunnelStatus>;
  GetLogs(): Promise<LogEntry[]>;
  ClearLogs(): Promise<void>;
  OpenURL(url: string): Promise<void>;
  CopyText(text: string): Promise<void>;
}

interface WailsRuntime {
  EventsOn(eventName: string, callback: (...data: any[]) => void): () => void;
  EventsOff(eventName: string, ...additionalEventNames: string[]): void;
}

declare global {
  interface Window {
    go?: {
      main?: {
        App?: WailsGoApp;
      };
    };
    runtime?: WailsRuntime;
  }
}

function getApp(): WailsGoApp | undefined {
  return window.go?.main?.App;
}

export const backend = {
  async getConfig(): Promise<AppConfig> {
    const app = getApp();
    if (!app) return DEFAULT_CONFIG;
    return app.GetConfig();
  },

  async saveConfig(cfg: AppConfig): Promise<AppConfig> {
    const app = getApp();
    if (!app) return cfg;
    return app.SaveConfig(cfg);
  },

  async getBinaryStatus(): Promise<BinaryStatus> {
    const app = getApp();
    if (!app) {
      return {
        installed: false,
        path: '',
        targetDir: '%LocalAppData%\\zt-tunnel-gui\\bin',
        targetPath: '%LocalAppData%\\zt-tunnel-gui\\bin\\cloudflared.exe',
        arch: 'amd64',
        version: '',
      };
    }
    return app.GetBinaryStatus();
  },

  async downloadCloudflared(): Promise<BinaryStatus> {
    const app = getApp();
    if (!app) throw new Error('Wails runtime 未就绪');
    return app.DownloadCloudflared();
  },

  async startTunnel(cfg: AppConfig): Promise<TunnelStatus> {
    const app = getApp();
    if (!app) throw new Error('Wails runtime 未就绪');
    return app.StartTunnel(cfg);
  },

  async stopTunnel(): Promise<TunnelStatus> {
    const app = getApp();
    if (!app) {
      return { state: 'stopped', mode: 'quick', publicUrl: '', startedAt: 0, error: '', pid: 0 };
    }
    return app.StopTunnel();
  },

  async getTunnelStatus(): Promise<TunnelStatus> {
    const app = getApp();
    if (!app) {
      return { state: 'stopped', mode: 'quick', publicUrl: '', startedAt: 0, error: '', pid: 0 };
    }
    return app.GetTunnelStatus();
  },

  async getLogs(): Promise<LogEntry[]> {
    const app = getApp();
    if (!app) return [];
    return app.GetLogs();
  },

  async clearLogs(): Promise<void> {
    const app = getApp();
    if (app) await app.ClearLogs();
  },

  async openURL(url: string): Promise<void> {
    const app = getApp();
    if (app) {
      await app.OpenURL(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },

  async copyText(text: string): Promise<void> {
    const app = getApp();
    if (app) {
      await app.CopyText(text);
      return;
    }
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
    }
  },

  onEvent<T = unknown>(eventName: string, handler: (payload: T) => void): () => void {
    const rt = window.runtime;
    if (!rt) return () => {};
    return rt.EventsOn(eventName, (data: T) => handler(data));
  },
};
