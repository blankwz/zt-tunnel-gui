package tunnel

import (
	"errors"
	"fmt"
	"strings"

	"zt-tunnel-gui/internal/config"
)

// NormalizeToken extracts the raw Cloudflare Zero Trust token even if the user
// pastes an entire install command such as:
//
//	cloudflared.exe service install eyJhIjoi...
//	cloudflared tunnel run --token eyJhIjoi...
func NormalizeToken(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	fields := strings.Fields(s)
	if len(fields) == 1 {
		return strings.Trim(fields[0], `"'`)
	}
	// Prefer the token right after --token or install, or the first eyJ... JWT/base64 token.
	for i, f := range fields {
		clean := strings.Trim(f, `"'`)
		if strings.HasPrefix(clean, "eyJ") && len(clean) > 20 {
			return clean
		}
		if (clean == "--token" || clean == "install") && i+1 < len(fields) {
			next := strings.Trim(fields[i+1], `"'`)
			if next != "" && !strings.HasPrefix(next, "-") {
				return next
			}
		}
	}
	return strings.Trim(fields[len(fields)-1], `"'`)
}

// hasFlag checks whether extra CLI args already specify a given flag (e.g. "--http-host-header").
func hasFlag(args []string, flagName string) bool {
	prefix := flagName + "="
	for _, a := range args {
		if a == flagName || strings.HasPrefix(a, prefix) {
			return true
		}
	}
	return false
}

// BuildArgs constructs the exact CLI arguments for cloudflared.exe based on user Config.
func BuildArgs(cfg config.Config) ([]string, error) {
	mode := cfg.Mode
	if mode == "" {
		mode = config.ModeQuick
	}

	extra, err := SplitCLIArgs(cfg.ExtraArgs)
	if err != nil {
		return nil, fmt.Errorf("自定义 CLI 参数解析失败: %w", err)
	}

	switch mode {
	case config.ModeQuick:
		host := strings.TrimSpace(cfg.Host)
		if host == "" {
			host = "127.0.0.1"
		}
		if cfg.Port < 1 || cfg.Port > 65535 {
			return nil, fmt.Errorf("端口号必须在 1 到 65535 之间，当前为 %d", cfg.Port)
		}
		scheme := cfg.Scheme
		if scheme != config.SchemeHTTP && scheme != config.SchemeHTTPS {
			scheme = config.SchemeHTTP
		}

		args := []string{
			"tunnel",
			"--url", fmt.Sprintf("%s://%s:%d", scheme, host, cfg.Port),
		}
		// Avoid duplicating --http-host-header if the user already specified it in ExtraArgs.
		if cfg.RewriteHostHeader && !hasFlag(extra, "--http-host-header") {
			args = append(args, "--http-host-header", fmt.Sprintf("%s:%d", host, cfg.Port))
		}
		if cfg.NoTLSVerify && !hasFlag(extra, "--no-tls-verify") {
			args = append(args, "--no-tls-verify")
		}
		if (cfg.Protocol == config.ProtocolHTTP2 || cfg.Protocol == config.ProtocolQUIC) && !hasFlag(extra, "--protocol") {
			args = append(args, "--protocol", cfg.Protocol)
		}
		args = append(args, extra...)
		return args, nil

	case config.ModeZeroTrust:
		token := NormalizeToken(cfg.Token)
		if token == "" {
			return nil, errors.New("请先填写 Cloudflare Zero Trust Tunnel Token")
		}
		args := []string{"tunnel"}
		if (cfg.Protocol == config.ProtocolHTTP2 || cfg.Protocol == config.ProtocolQUIC) && !hasFlag(extra, "--protocol") {
			args = append(args, "--protocol", cfg.Protocol)
		}
		args = append(args, "run", "--token", token)
		args = append(args, extra...)
		return args, nil

	default:
		return nil, fmt.Errorf("不支持的隧道模式: %s", mode)
	}
}

// SplitCLIArgs splits a shell-style argument string into tokens, supporting
// single quotes, double quotes, and backslash escapes.
func SplitCLIArgs(raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}

	var args []string
	var cur strings.Builder
	inSingle := false
	inDouble := false
	escaped := false
	hasToken := false

	for _, r := range raw {
		if escaped {
			cur.WriteRune(r)
			escaped = false
			hasToken = true
			continue
		}
		if r == '\\' && !inSingle {
			escaped = true
			hasToken = true
			continue
		}
		if r == '\'' && !inDouble {
			inSingle = !inSingle
			hasToken = true
			continue
		}
		if r == '"' && !inSingle {
			inDouble = !inDouble
			hasToken = true
			continue
		}
		if (r == ' ' || r == '\t' || r == '\n' || r == '\r') && !inSingle && !inDouble {
			if hasToken {
				args = append(args, cur.String())
				cur.Reset()
				hasToken = false
			}
			continue
		}
		cur.WriteRune(r)
		hasToken = true
	}

	if inSingle || inDouble {
		return nil, errors.New("存在未闭合的引号")
	}
	if escaped {
		cur.WriteRune('\\')
	}
	if hasToken {
		args = append(args, cur.String())
	}
	return args, nil
}
