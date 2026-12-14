package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStoreLoadDefaultWhenMissing(t *testing.T) {
	dir := t.TempDir()
	store, err := NewStore(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	cfg, err := store.Load()
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.Mode != ModeQuick || cfg.Host != "127.0.0.1" || cfg.Port != 8787 || !cfg.RewriteHostHeader {
		t.Fatalf("unexpected default config: %+v", cfg)
	}
}

func TestStoreSaveAndLoadRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nested", "config.json")
	store, err := NewStore(path)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	in := Config{
		Mode:              ModeZeroTrust,
		Host:              "localhost",
		Port:              3000,
		Scheme:            SchemeHTTPS,
		Token:             "eyJhIjoiMTIzIn0=",
		PathSuffix:        "/mcp",
		RewriteHostHeader: false,
		NoTLSVerify:       true,
		Protocol:          ProtocolHTTP2,
		ExtraArgs:         "--loglevel debug",
		MinimizeToTray:    true,
		AutoStart:         true,
	}
	if err := store.Save(in); err != nil {
		t.Fatalf("Save failed: %v", err)
	}

	out, err := store.Load()
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if out != in {
		t.Fatalf("round-trip mismatch:\ngot:  %+v\nwant: %+v", out, in)
	}
}

func TestConfigNormalize(t *testing.T) {
	cfg := Config{
		Mode:     "invalid",
		Host:     "   ",
		Port:     99999,
		Scheme:   "ftp",
		Protocol: "udp",
	}
	cfg.Normalize()
	if cfg.Mode != ModeQuick {
		t.Errorf("expected ModeQuick, got %s", cfg.Mode)
	}
	if cfg.Host != "127.0.0.1" {
		t.Errorf("expected 127.0.0.1, got %s", cfg.Host)
	}
	if cfg.Port != 8787 {
		t.Errorf("expected 8787, got %d", cfg.Port)
	}
	if cfg.Scheme != SchemeHTTP {
		t.Errorf("expected http, got %s", cfg.Scheme)
	}
	if cfg.Protocol != ProtocolAuto {
		t.Errorf("expected auto, got %s", cfg.Protocol)
	}

	// Ensure tmp file is never left behind after Save
	dir := t.TempDir()
	store, _ := NewStore(filepath.Join(dir, "config.json"))
	if err := store.Save(cfg); err != nil {
		t.Fatalf("Save failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "config.json.tmp")); !os.IsNotExist(err) {
		t.Errorf("expected temp file to be cleaned up")
	}
}
