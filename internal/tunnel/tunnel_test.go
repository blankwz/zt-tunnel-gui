package tunnel

import (
	"reflect"
	"runtime"
	"sync"
	"testing"
	"time"

	"zt-tunnel-gui/internal/config"
)

func TestBuildArgsQuickTunnelDefaults(t *testing.T) {
	cfg := config.DefaultConfig()
	args, err := BuildArgs(cfg)
	if err != nil {
		t.Fatalf("BuildArgs failed: %v", err)
	}
	want := []string{
		"tunnel",
		"--url", "http://127.0.0.1:8787",
		"--http-host-header", "127.0.0.1:8787",
	}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("args mismatch:\ngot:  %v\nwant: %v", args, want)
	}
}

func TestBuildArgsDeduplicatesHostHeader(t *testing.T) {
	cfg := config.DefaultConfig()
	cfg.Port = 8786
	cfg.RewriteHostHeader = true
	cfg.ExtraArgs = "--http-host-header 127.0.0.1:9999"

	args, err := BuildArgs(cfg)
	if err != nil {
		t.Fatalf("BuildArgs failed: %v", err)
	}
	want := []string{
		"tunnel",
		"--url", "http://127.0.0.1:8786",
		"--http-host-header", "127.0.0.1:9999",
	}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("expected no duplicate --http-host-header:\ngot:  %v\nwant: %v", args, want)
	}
}

func TestNormalizeTokenFromInstallCommand(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{
			in:   "eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ==",
			want: "eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ==",
		},
		{
			in:   "cloudflared.exe service install eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ==",
			want: "eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ==",
		},
		{
			in:   `cloudflared tunnel run --token "eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ=="`,
			want: "eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ==",
		},
	}
	for _, tc := range cases {
		if got := NormalizeToken(tc.in); got != tc.want {
			t.Errorf("NormalizeToken(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestBuildArgsZeroTrustMode(t *testing.T) {
	cfg := config.Config{
		Mode:      config.ModeZeroTrust,
		Token:     "cloudflared.exe service install eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ==",
		Protocol:  config.ProtocolQUIC,
		ExtraArgs: "--ha-connections 2",
	}
	args, err := BuildArgs(cfg)
	if err != nil {
		t.Fatalf("BuildArgs failed: %v", err)
	}
	want := []string{
		"tunnel",
		"--protocol", "quic",
		"run",
		"--token", "eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAifQ==",
		"--ha-connections", "2",
	}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("args mismatch:\ngot:  %v\nwant: %v", args, want)
	}
}

func TestDiagnoseErrorCases(t *testing.T) {
	cases := []struct {
		line     string
		wantCode string
	}{
		{"quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed", "rate_limit_429"},
		{"Provided Tunnel token is not valid.", "invalid_token"},
		{"ERR Failed to dial a quic connection error=\"timeout: no recent network activity\"", "network_quic"},
		{"lookup api.trycloudflare.com: no such host", "dns_error"},
		{"ERR Unable to reach the origin service. The service may be down: dial tcp 127.0.0.1:8787: connectex: No connection could be made", "origin_refused"},
		{"x509: certificate signed by unknown authority", "tls_verify"},
		{"INF Starting tunnel", ""},
	}
	for _, tc := range cases {
		hint := DiagnoseError(tc.line)
		if tc.wantCode == "" {
			if hint != nil {
				t.Errorf("expected nil hint for %q, got %+v", tc.line, hint)
			}
			continue
		}
		if hint == nil || hint.Code != tc.wantCode || hint.DocURL == "" {
			t.Errorf("DiagnoseError(%q) = %+v, want code %q with DocURL", tc.line, hint, tc.wantCode)
		}
	}
}

func TestExtractQuickTunnelURL(t *testing.T) {
	line := `2026-12-14T08:00:00Z INF |  https://gentle-river-4291.trycloudflare.com  |`
	if got := ExtractQuickTunnelURL(line); got != "https://gentle-river-4291.trycloudflare.com" {
		t.Fatalf("unexpected url: %s", got)
	}
}

func TestLogBufferCapsAt500(t *testing.T) {
	buf := NewLogBuffer(MaxLogLines)
	for i := 0; i < 650; i++ {
		buf.Append(LogEntry{Stream: "stderr", Line: "line"})
	}
	if len(buf.Snapshot()) != MaxLogLines {
		t.Fatalf("expected %d lines", MaxLogLines)
	}
}

type mockEmitter struct {
	mu     sync.Mutex
	events []string
}

func (e *mockEmitter) Emit(name string, data ...interface{}) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.events = append(e.events, name)
}

func TestManagerLifecycleAndURLExtraction(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test uses /bin/sh on non-Windows")
	}

	em := &mockEmitter{}
	mgr := NewManager(em)

	script := `echo "2026-12-14 INF | https://fast-cloud-2026.trycloudflare.com |" >&2; sleep 10`
	if err := mgr.StartCommand("/bin/sh", []string{"-c", script}, config.ModeQuick); err != nil {
		t.Fatalf("StartCommand failed: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st := mgr.Status()
		if st.State == StateRunning && st.PublicURL == "https://fast-cloud-2026.trycloudflare.com" {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	st := mgr.Status()
	if st.State != StateRunning || st.PublicURL != "https://fast-cloud-2026.trycloudflare.com" {
		t.Fatalf("expected running with extracted URL, got: %+v", st)
	}

	if err := mgr.Stop(); err != nil {
		t.Fatalf("Stop failed: %v", err)
	}
	if mgr.Status().State != StateStopped {
		t.Fatalf("expected stopped after Stop()")
	}
}
