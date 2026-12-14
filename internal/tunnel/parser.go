package tunnel

import (
	"regexp"
	"strings"
	"sync"
)

const MaxLogLines = 500

var quickTunnelURLRegex = regexp.MustCompile(`https://[a-zA-Z0-9-]+\.trycloudflare\.com`)

// ErrorHint provides structured, actionable troubleshooting guidance for common cloudflared errors.
type ErrorHint struct {
	Code       string `json:"code"`       // e.g. "rate_limit_429", "network_quic", "invalid_token", "origin_refused", "tls_verify"
	Title      string `json:"title"`      // Short Chinese headline
	Detail     string `json:"detail"`     // Clear explanation + how to fix
	QuickFix   string `json:"quickFix"`   // Optional UI quick action: "switch_zerotrust" | "switch_http2" | "enable_no_tls_verify" | ""
	DocTitle   string `json:"docTitle"`   // Label for official doc link
	DocURL     string `json:"docUrl"`     // Official Cloudflare documentation URL
}

// DiagnoseError inspects a cloudflared stderr/stdout line and returns a structured ErrorHint if a known issue matches.
func DiagnoseError(line string) *ErrorHint {
	lower := strings.ToLower(line)

	// 1. Cloudflare Quick Tunnel HTTP 429 rate limit
	if strings.Contains(lower, "status 429") ||
		strings.Contains(lower, "tunnelstore request failed") ||
		strings.Contains(lower, "too many requests") {
		return &ErrorHint{
			Code:     "rate_limit_429",
			Title:    "临时隧道触发 Cloudflare 限流 (HTTP 429)",
			Detail:   "当前出口 IP（常见于共享代理/VPN 节点或短时间频繁启停）请求 trycloudflare.com 过于频繁。建议切换节点或直连后稍等几分钟重试，或改用免限流的 Zero Trust 固定域名模式。",
			QuickFix: "switch_zerotrust",
			DocTitle: "查看 Quick Tunnel 限制说明",
			DocURL:   "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/",
		}
	}

	// 2. Invalid or expired Zero Trust Tunnel Token
	if strings.Contains(lower, "provided tunnel token is not valid") ||
		strings.Contains(lower, "invalid tunnel token") ||
		strings.Contains(lower, "failed to parse token") ||
		(strings.Contains(lower, "token") && strings.Contains(lower, "unauthorized")) {
		return &ErrorHint{
			Code:     "invalid_token",
			Title:    "Zero Trust Tunnel Token 无效或格式错误",
			Detail:   "请确认从 Cloudflare Zero Trust 控制台完整复制了 eyJ... 开头的 Token（支持直接粘贴整条 cloudflared service install 命令），且该隧道未被删除。",
			QuickFix: "",
			DocTitle: "查看 Zero Trust 创建教程",
			DocURL:   "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/",
		}
	}

	// 3. QUIC / UDP blocked or edge connection timeout
	if strings.Contains(lower, "failed to dial a quic connection") ||
		strings.Contains(lower, "failed to accept quic stream") ||
		strings.Contains(lower, "no recent network activity") ||
		strings.Contains(lower, "tls handshake timeout") ||
		(strings.Contains(lower, "failed to dial") && strings.Contains(lower, "timeout")) {
		return &ErrorHint{
			Code:     "network_quic",
			Title:    "连接 Cloudflare 边缘节点超时（UDP/QUIC 可能受限）",
			Detail:   "当前网络环境可能拦截了 QUIC (UDP 7844) 流量。建议一键将传输协议切换为 http2 后重新启动，或检查代理/防火墙放行规则。",
			QuickFix: "switch_http2",
			DocTitle: "查看防火墙与协议端口要求",
			DocURL:   "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/deploy-tunnels/tunnel-with-firewall/",
		}
	}

	// 4. DNS resolution failure
	if strings.Contains(lower, "no such host") || strings.Contains(lower, "lookup api.trycloudflare.com") {
		return &ErrorHint{
			Code:     "dns_error",
			Title:    "无法解析 Cloudflare 域名 (DNS 异常)",
			Detail:   "请检查本机网络连接、DNS 配置或代理软件是否正常运行，确认可访问 trycloudflare.com / cloudflare.com。",
			QuickFix: "",
			DocTitle: "查看网络连通性排查文档",
			DocURL:   "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/deploy-tunnels/tunnel-with-firewall/",
		}
	}

	// 5. Local TLS certificate verification error
	if strings.Contains(lower, "x509:") ||
		strings.Contains(lower, "certificate signed by unknown authority") ||
		strings.Contains(lower, "first record does not look like a tls handshake") {
		return &ErrorHint{
			Code:     "tls_verify",
			Title:    "本地服务 TLS / 协议不匹配",
			Detail:   "若本地端口运行的是自签 HTTPS 服务，请开启「跳过本地 TLS 证书校验 (--no-tls-verify)」；若本地是普通 HTTP 服务，请确认协议下拉框选择了 http。",
			QuickFix: "enable_no_tls_verify",
			DocTitle: "查看本地源站 TLS 配置说明",
			DocURL:   "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/origin-configuration/",
		}
	}

	// 6. Local origin service not listening / connection refused
	if strings.Contains(lower, "unable to reach the origin service") ||
		strings.Contains(lower, "connection refused") ||
		strings.Contains(lower, "connectex: no connection could be made") {
		return &ErrorHint{
			Code:     "origin_refused",
			Title:    "无法连接到本机目标端口",
			Detail:   "隧道已收到外部请求，但本机目标端口拒绝连接。请确认你的本地服务已启动并正在监听填写的地址与端口。",
			QuickFix: "",
			DocTitle: "查看常见隧道排错文档",
			DocURL:   "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/troubleshoot-tunnels/",
		}
	}

	return nil
}

// ExtractQuickTunnelURL extracts the first trycloudflare.com HTTPS URL from a log line.
func ExtractQuickTunnelURL(line string) string {
	return quickTunnelURLRegex.FindString(line)
}

// IsZeroTrustConnected checks whether a cloudflared log line indicates an established edge connection.
func IsZeroTrustConnected(line string) bool {
	return strings.Contains(line, "Registered tunnel connection")
}

// BuildFullURL combines a base tunnel URL with an optional path suffix (e.g. "/mcp" or "mcp").
func BuildFullURL(baseURL, suffix string) string {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	suffix = strings.TrimSpace(suffix)
	if baseURL == "" || suffix == "" {
		return baseURL
	}
	if !strings.HasPrefix(suffix, "/") && !strings.HasPrefix(suffix, "?") && !strings.HasPrefix(suffix, "#") {
		suffix = "/" + suffix
	}
	return baseURL + suffix
}

// LogEntry represents a single captured stdout/stderr line from cloudflared.
type LogEntry struct {
	Timestamp string `json:"timestamp"`
	Stream    string `json:"stream"` // "stdout" | "stderr" | "system"
	Line      string `json:"line"`
}

// LogBuffer is a bounded, concurrency-safe log buffer keeping the most recent MaxLogLines entries.
type LogBuffer struct {
	mu      sync.RWMutex
	max     int
	entries []LogEntry
}

// NewLogBuffer creates a LogBuffer with capacity max (defaults to MaxLogLines if <= 0).
func NewLogBuffer(max int) *LogBuffer {
	if max <= 0 {
		max = MaxLogLines
	}
	return &LogBuffer{
		max:     max,
		entries: make([]LogEntry, 0, max),
	}
}

// Append adds a LogEntry, evicting the oldest entry if capacity is exceeded.
func (b *LogBuffer) Append(entry LogEntry) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.entries) >= b.max {
		copy(b.entries, b.entries[1:])
		b.entries[len(b.entries)-1] = entry
		return
	}
	b.entries = append(b.entries, entry)
}

// Snapshot returns a copy of all buffered log entries in chronological order.
func (b *LogBuffer) Snapshot() []LogEntry {
	b.mu.RLock()
	defer b.mu.RUnlock()
	out := make([]LogEntry, len(b.entries))
	copy(out, b.entries)
	return out
}

// Clear empties the log buffer.
func (b *LogBuffer) Clear() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.entries = b.entries[:0]
}
