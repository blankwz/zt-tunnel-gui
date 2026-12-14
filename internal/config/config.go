package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

const (
	AppDirName     = "zt-tunnel-gui"
	ConfigFileName = "config.json"

	ModeQuick     = "quick"
	ModeZeroTrust = "zerotrust"

	SchemeHTTP  = "http"
	SchemeHTTPS = "https"

	ProtocolAuto  = "auto"
	ProtocolHTTP2 = "http2"
	ProtocolQUIC  = "quic"
)

// Config holds all user-persisted settings for zt-tunnel-gui.
type Config struct {
	Mode              string `json:"mode"`
	Host              string `json:"host"`
	Port              int    `json:"port"`
	Scheme            string `json:"scheme"`
	Token             string `json:"token"`
	PathSuffix        string `json:"pathSuffix"`
	RewriteHostHeader bool   `json:"rewriteHostHeader"`
	NoTLSVerify       bool   `json:"noTlsVerify"`
	Protocol          string `json:"protocol"`
	ExtraArgs         string `json:"extraArgs"`
	MinimizeToTray    bool   `json:"minimizeToTray"`
	AutoStart         bool   `json:"autoStart"`
}

// DefaultConfig returns sensible out-of-the-box defaults.
func DefaultConfig() Config {
	return Config{
		Mode:              ModeQuick,
		Host:              "127.0.0.1",
		Port:              8787,
		Scheme:            SchemeHTTP,
		Token:             "",
		PathSuffix:        "",
		RewriteHostHeader: true,
		NoTLSVerify:       false,
		Protocol:          ProtocolAuto,
		ExtraArgs:         "",
		MinimizeToTray:    false,
		AutoStart:         false,
	}
}

// Normalize clamps or fills any invalid/empty fields with safe defaults.
func (c *Config) Normalize() {
	if c.Mode != ModeQuick && c.Mode != ModeZeroTrust {
		c.Mode = ModeQuick
	}
	c.Host = strings.TrimSpace(c.Host)
	if c.Host == "" {
		c.Host = "127.0.0.1"
	}
	if c.Port < 1 || c.Port > 65535 {
		c.Port = 8787
	}
	if c.Scheme != SchemeHTTP && c.Scheme != SchemeHTTPS {
		c.Scheme = SchemeHTTP
	}
	c.Token = strings.TrimSpace(c.Token)
	c.PathSuffix = strings.TrimSpace(c.PathSuffix)
	if c.Protocol != ProtocolAuto && c.Protocol != ProtocolHTTP2 && c.Protocol != ProtocolQUIC {
		c.Protocol = ProtocolAuto
	}
	c.ExtraArgs = strings.TrimSpace(c.ExtraArgs)
}

// DefaultConfigPath resolves %AppData%\zt-tunnel-gui\config.json on Windows
// (or os.UserConfigDir()/zt-tunnel-gui/config.json on other platforms).
func DefaultConfigPath() (string, error) {
	if appData := os.Getenv("APPDATA"); appData != "" {
		return filepath.Join(appData, AppDirName, ConfigFileName), nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, AppDirName, ConfigFileName), nil
}

// Store manages reading and atomically writing Config JSON files.
type Store struct {
	path string
}

// NewStore creates a Store bound to a specific path. If path is empty,
// DefaultConfigPath() is used.
func NewStore(path string) (*Store, error) {
	if path == "" {
		var err error
		path, err = DefaultConfigPath()
		if err != nil {
			return nil, err
		}
	}
	return &Store{path: path}, nil
}

// Path returns the resolved config.json path.
func (s *Store) Path() string {
	return s.path
}

// Load reads config.json from disk. If the file does not exist, DefaultConfig is returned without error.
func (s *Store) Load() (Config, error) {
	cfg := DefaultConfig()
	data, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return cfg, nil
		}
		return cfg, err
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return cfg, nil
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return DefaultConfig(), err
	}
	cfg.Normalize()
	return cfg, nil
}

// Save atomically persists Config to disk using a temporary file + rename.
func (s *Store) Save(cfg Config) error {
	cfg.Normalize()
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')

	tmpPath := s.path + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, s.path); err != nil {
		// On Windows, os.Rename may fail if destination exists on older setups;
		// fallback to removing destination and retrying rename.
		_ = os.Remove(s.path)
		if err2 := os.Rename(tmpPath, s.path); err2 != nil {
			_ = os.Remove(tmpPath)
			return err2
		}
	}
	return nil
}
