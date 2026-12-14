package tunnel

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"

	"zt-tunnel-gui/internal/config"
)

const (
	StateStopped  = "stopped"
	StateStarting = "starting"
	StateRunning  = "running"
	StateError    = "error"

	EventStatus = "tunnel:status"
	EventLog    = "tunnel:log"
	EventURL    = "tunnel:url"
)

// Emitter abstracts Wails runtime.EventsEmit for decoupled testing.
type Emitter interface {
	Emit(eventName string, data ...interface{})
}

type noopEmitter struct{}

func (noopEmitter) Emit(string, ...interface{}) {}

// StatusSnapshot is sent to the frontend whenever tunnel state changes.
type StatusSnapshot struct {
	State     string     `json:"state"`
	Mode      string     `json:"mode"`
	PublicURL string     `json:"publicUrl"`
	StartedAt int64      `json:"startedAt"` // Unix milliseconds; 0 if stopped
	Error     string     `json:"error"`
	ErrorHint *ErrorHint `json:"errorHint,omitempty"`
	PID       int        `json:"pid"`
}

// Manager controls the lifecycle of a single cloudflared child process.
type Manager struct {
	mu       sync.Mutex
	emitter  Emitter
	logs     *LogBuffer
	cmd      *exec.Cmd
	guard    *processGuard
	stopping bool
	status   StatusSnapshot
	doneCh   chan struct{}
}

// NewManager creates a new tunnel Manager.
func NewManager(emitter Emitter) *Manager {
	if emitter == nil {
		emitter = noopEmitter{}
	}
	return &Manager{
		emitter: emitter,
		logs:    NewLogBuffer(MaxLogLines),
		status: StatusSnapshot{
			State: StateStopped,
		},
	}
}

// SetEmitter replaces the event emitter (e.g. once Wails OnStartup provides a context).
func (m *Manager) SetEmitter(emitter Emitter) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if emitter == nil {
		emitter = noopEmitter{}
	}
	m.emitter = emitter
}

// Status returns the current tunnel StatusSnapshot.
func (m *Manager) Status() StatusSnapshot {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.status
}

// Logs returns the buffered log entries (up to 500 lines).
func (m *Manager) Logs() []LogEntry {
	return m.logs.Snapshot()
}

// ClearLogs clears the in-memory log buffer.
func (m *Manager) ClearLogs() {
	m.logs.Clear()
}

// Start launches cloudflared with arguments derived from cfg.
func (m *Manager) Start(binaryPath string, cfg config.Config) error {
	if strings.TrimSpace(binaryPath) == "" {
		return errors.New("未找到 cloudflared.exe，请先点击下载")
	}
	args, err := BuildArgs(cfg)
	if err != nil {
		return err
	}
	return m.StartCommand(binaryPath, args, cfg.Mode)
}

// StartCommand launches the specified binary and args (exposed for testing with mock executables).
func (m *Manager) StartCommand(binaryPath string, args []string, mode string) error {
	m.mu.Lock()
	if m.cmd != nil {
		m.mu.Unlock()
		return errors.New("隧道正在运行中，请先停止当前隧道")
	}

	cmd := exec.Command(binaryPath, args...)
	configureHiddenProcess(cmd)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		m.mu.Unlock()
		return fmt.Errorf("创建 stdout 管道失败: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		m.mu.Unlock()
		return fmt.Errorf("创建 stderr 管道失败: %w", err)
	}

	if err := cmd.Start(); err != nil {
		m.mu.Unlock()
		return fmt.Errorf("启动 cloudflared 失败: %w", err)
	}

	pid := cmd.Process.Pid
	guard := attachProcessGuard(pid)
	doneCh := make(chan struct{})

	m.cmd = cmd
	m.guard = guard
	m.stopping = false
	m.doneCh = doneCh
	m.status = StatusSnapshot{
		State:     StateStarting,
		Mode:      mode,
		PublicURL: "",
		StartedAt: time.Now().UnixMilli(),
		Error:     "",
		ErrorHint: nil,
		PID:       pid,
	}
	snap := m.status
	emitter := m.emitter
	m.mu.Unlock()

	m.appendLog("system", fmt.Sprintf("已启动进程 (PID %d): %s %s", pid, binaryPath, sanitizeArgsForLog(args)))
	emitter.Emit(EventStatus, snap)

	var readerWG sync.WaitGroup
	readerWG.Add(2)
	go func() {
		defer readerWG.Done()
		m.readStream("stdout", stdout)
	}()
	go func() {
		defer readerWG.Done()
		m.readStream("stderr", stderr)
	}()

	go func() {
		readerWG.Wait()
		waitErr := cmd.Wait()

		m.mu.Lock()
		wasStopping := m.stopping
		lastHint := m.status.ErrorHint
		if m.guard != nil {
			m.guard.Terminate()
		}
		m.cmd = nil
		m.guard = nil
		m.stopping = false

		if wasStopping {
			m.status = StatusSnapshot{
				State:     StateStopped,
				Mode:      mode,
				PublicURL: "",
				StartedAt: 0,
				Error:     "",
				ErrorHint: nil,
				PID:       0,
			}
		} else if waitErr != nil {
			errMsg := fmt.Sprintf("隧道异常退出: %v", waitErr)
			if lastHint == nil {
				lastHint = &ErrorHint{
					Code:     "process_exit",
					Title:    "cloudflared 异常退出",
					Detail:   "进程非正常终止，请展开下方「运行日志」查看具体报错，或查阅 Cloudflare Tunnel 官方排错文档。",
					DocTitle: "查看官方排错文档",
					DocURL:   "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/troubleshoot-tunnels/",
				}
			}
			m.status = StatusSnapshot{
				State:     StateError,
				Mode:      mode,
				PublicURL: "",
				StartedAt: 0,
				Error:     errMsg,
				ErrorHint: lastHint,
				PID:       0,
			}
		} else {
			m.status = StatusSnapshot{
				State:     StateStopped,
				Mode:      mode,
				PublicURL: "",
				StartedAt: 0,
				Error:     "",
				ErrorHint: nil,
				PID:       0,
			}
		}
		finalSnap := m.status
		em := m.emitter
		close(doneCh)
		m.mu.Unlock()

		if wasStopping {
			m.appendLog("system", "隧道已停止，子进程已彻底清理。")
		} else if waitErr != nil {
			m.appendLog("system", fmt.Sprintf("cloudflared 异常退出: %v", waitErr))
		} else {
			m.appendLog("system", "cloudflared 已退出。")
		}
		em.Emit(EventStatus, finalSnap)
	}()

	return nil
}

// Stop forcefully terminates the running cloudflared process tree and waits briefly for cleanup.
func (m *Manager) Stop() error {
	m.mu.Lock()
	if m.cmd == nil {
		m.status.State = StateStopped
		m.status.PublicURL = ""
		m.status.StartedAt = 0
		m.status.PID = 0
		snap := m.status
		em := m.emitter
		m.mu.Unlock()
		em.Emit(EventStatus, snap)
		return nil
	}

	m.stopping = true
	guard := m.guard
	proc := m.cmd.Process
	doneCh := m.doneCh
	m.mu.Unlock()

	if guard != nil {
		guard.Terminate()
	}
	if proc != nil {
		_ = proc.Kill()
	}

	select {
	case <-doneCh:
	case <-time.After(3 * time.Second):
	}
	return nil
}

func (m *Manager) readStream(stream string, r io.Reader) {
	scanner := bufio.NewScanner(r)
	buf := make([]byte, 0, 64*1024)
	scanner.Buffer(buf, 256*1024)

	for scanner.Scan() {
		line := scanner.Text()
		m.appendLog(stream, line)
		m.inspectLine(line)
	}
}

func (m *Manager) inspectLine(line string) {
	// 1. Check for Quick Tunnel trycloudflare.com URL
	if url := ExtractQuickTunnelURL(line); url != "" {
		m.mu.Lock()
		changed := m.status.PublicURL != url || m.status.State != StateRunning
		if changed {
			m.status.PublicURL = url
			m.status.State = StateRunning
			m.status.Error = ""
			m.status.ErrorHint = nil
		}
		snap := m.status
		em := m.emitter
		m.mu.Unlock()

		if changed {
			em.Emit(EventURL, url)
			em.Emit(EventStatus, snap)
		}
		return
	}

	// 2. Check for Zero Trust tunnel connection registration
	if IsZeroTrustConnected(line) {
		m.mu.Lock()
		changed := m.status.State != StateRunning || m.status.ErrorHint != nil
		if changed {
			m.status.State = StateRunning
			m.status.Error = ""
			m.status.ErrorHint = nil
		}
		snap := m.status
		em := m.emitter
		m.mu.Unlock()

		if changed {
			em.Emit(EventStatus, snap)
		}
		return
	}

	// 3. Diagnose known error patterns and surface actionable hints immediately
	if hint := DiagnoseError(line); hint != nil {
		m.mu.Lock()
		shouldEmit := m.status.ErrorHint == nil || m.status.ErrorHint.Code != hint.Code
		m.status.ErrorHint = hint
		snap := m.status
		em := m.emitter
		m.mu.Unlock()

		if shouldEmit {
			em.Emit(EventStatus, snap)
		}
	}
}

func (m *Manager) appendLog(stream, line string) {
	entry := LogEntry{
		Timestamp: time.Now().Format("15:04:05"),
		Stream:    stream,
		Line:      line,
	}
	m.logs.Append(entry)

	m.mu.Lock()
	em := m.emitter
	m.mu.Unlock()
	em.Emit(EventLog, entry)
}

// sanitizeArgsForLog masks the Zero Trust token so it never leaks in UI logs.
func sanitizeArgsForLog(args []string) string {
	safe := make([]string, len(args))
	copy(safe, args)
	for i := 0; i < len(safe)-1; i++ {
		if safe[i] == "--token" {
			safe[i+1] = "***"
		}
	}
	return strings.Join(safe, " ")
}
