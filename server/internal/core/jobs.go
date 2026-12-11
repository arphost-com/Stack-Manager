package core

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type ActionJob struct {
	mu sync.RWMutex `json:"-"`

	ID        string    `json:"id"`
	Project   string    `json:"project"`
	Action    string    `json:"action"`
	Status    string    `json:"status"`
	Success   bool      `json:"success"`
	ExitCode  int       `json:"exit_code"`
	Output    string    `json:"output"`
	StartedAt time.Time `json:"started_at"`
	EndedAt   time.Time `json:"ended_at,omitempty"`
	Duration  string    `json:"duration,omitempty"`
	Error     string    `json:"error,omitempty"`
}

type JobManager struct {
	mu                 sync.RWMutex
	jobs               map[string]*ActionJob
	store              JobStore
	completionHandlers []func(*ActionJob)
}

type JobStore interface {
	SaveJob(context.Context, *ActionJob) error
	LoadJob(context.Context, string) (*ActionJob, error)
	ListJobs(context.Context) ([]ActionJob, error)
}

func NewJobManager(store JobStore) *JobManager {
	return &JobManager{jobs: make(map[string]*ActionJob), store: store}
}

// AddCompletionHandler registers a callback invoked after every tracked job.
// Manual jobs also invoke it; handlers must safely ignore jobs they do not own.
func (m *JobManager) AddCompletionHandler(handler func(*ActionJob)) {
	m.mu.Lock()
	m.completionHandlers = append(m.completionHandlers, handler)
	m.mu.Unlock()
}

func (m *JobManager) Start(engine *Engine, project *Project, action string, timeoutSecs int) (*ActionJob, error) {
	action = strings.ToLower(strings.TrimSpace(action))
	if !validJobAction(action) {
		return nil, fmt.Errorf("invalid action: %s", action)
	}
	if timeoutSecs < 0 {
		return nil, fmt.Errorf("timeout cannot be negative")
	}
	// Every job path (dashboard, bulk, schedules) comes through here, so the
	// controller's own project is refused once for all of them.
	if engine != nil && engine.IsControllerProject(project) {
		if msg, blocked := ControllerBlockedAction(action); blocked {
			return nil, fmt.Errorf("%s", msg)
		}
	}
	id, err := randomJobID()
	if err != nil {
		return nil, err
	}
	job := &ActionJob{
		ID:        id,
		Project:   project.Name,
		Action:    action,
		Status:    "running",
		StartedAt: time.Now().UTC(),
	}

	m.mu.Lock()
	m.jobs[id] = job
	m.mu.Unlock()

	go m.run(engine, project, job, timeoutSecs)
	return JobSnapshot(job), nil
}

// StartSystemPrune tracks a host-level Docker cleanup as an asynchronous job.
// Only the explicitly scheduled full-prune action is accepted here so project
// job endpoints cannot accidentally expose arbitrary prune modes.
func (m *JobManager) StartSystemPrune(engine *Engine) (*ActionJob, error) {
	id, err := randomJobID()
	if err != nil {
		return nil, err
	}
	job := &ActionJob{
		ID: id, Project: "(system)", Action: "prune-system-all",
		Status: "running", StartedAt: time.Now().UTC(),
	}
	m.mu.Lock()
	m.jobs[id] = job
	m.mu.Unlock()
	go m.runSystemPrune(engine, job)
	return JobSnapshot(job), nil
}

func (m *JobManager) runSystemPrune(engine *Engine, job *ActionJob) {
	result := engine.Prune("system-all")
	updateJob(job, func(j *ActionJob) {
		j.Success = result.Success
		j.ExitCode = result.ExitCode
		j.Output = result.Output
		if !result.Success {
			j.Status = "failed"
			j.Error = "full Docker system prune failed"
		} else {
			j.Status = "completed"
		}
		j.EndedAt = time.Now().UTC()
		j.Duration = j.EndedAt.Sub(j.StartedAt).Round(time.Millisecond).String()
	})
	_ = m.save(job)
	m.mu.RLock()
	handlers := append([]func(*ActionJob){}, m.completionHandlers...)
	m.mu.RUnlock()
	for _, handler := range handlers {
		handler(JobSnapshot(job))
	}
}

func (m *JobManager) StartSkipped(project *Project, action, output string) (*ActionJob, error) {
	id, err := randomJobID()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	job := &ActionJob{
		ID:        id,
		Project:   project.Name,
		Action:    action,
		Status:    "skipped",
		Success:   true,
		ExitCode:  0,
		Output:    output,
		StartedAt: now,
		EndedAt:   now,
		Duration:  "0s",
	}
	if m.store != nil {
		_ = m.store.SaveJob(context.Background(), job)
	}
	return JobSnapshot(job), nil
}

// RecordResult persists a synchronous operation (including bulk operations)
// in the same history used by asynchronous action jobs.
func (m *JobManager) RecordResult(result OpResult) (*ActionJob, error) {
	id, err := randomJobID()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	status := "completed"
	if !result.Success {
		status = "failed"
	}
	job := &ActionJob{
		ID: id, Project: result.Project, Action: result.Action, Status: status,
		Success: result.Success, ExitCode: result.ExitCode, Output: result.Output,
		StartedAt: now, EndedAt: now, Duration: result.Duration,
	}
	if !result.Success {
		job.Error = "operation failed"
	}
	m.mu.Lock()
	m.jobs[id] = job
	m.mu.Unlock()
	if err := m.save(job); err != nil {
		return nil, err
	}
	return JobSnapshot(job), nil
}

func (m *JobManager) Get(id string) (*ActionJob, bool) {
	m.mu.RLock()
	job, ok := m.jobs[id]
	m.mu.RUnlock()
	if !ok {
		if m.store == nil {
			return nil, false
		}
		job, err := m.store.LoadJob(context.Background(), id)
		if err != nil {
			return nil, false
		}
		return job, true
	}
	return JobSnapshot(job), true
}

func (m *JobManager) List() []ActionJob {
	m.mu.RLock()
	jobs := make([]ActionJob, 0, len(m.jobs))
	for _, job := range m.jobs {
		jobs = append(jobs, *JobSnapshot(job))
	}
	live := make(map[string]struct{}, len(m.jobs))
	for id := range m.jobs {
		live[id] = struct{}{}
	}
	m.mu.RUnlock()

	if m.store != nil {
		stored, err := m.store.ListJobs(context.Background())
		if err == nil {
			for _, job := range stored {
				if _, ok := live[job.ID]; !ok {
					jobs = append(jobs, job)
				}
			}
		}
	}
	return jobs
}

func (m *JobManager) run(engine *Engine, project *Project, job *ActionJob, timeoutSecs int) {
	defer func() {
		updateJob(job, func(j *ActionJob) {
			j.EndedAt = time.Now().UTC()
			j.Duration = j.EndedAt.Sub(j.StartedAt).Round(time.Millisecond).String()
			if j.Status == "running" {
				j.Status = "completed"
			}
		})
		_ = m.save(job)
		m.mu.RLock()
		handlers := append([]func(*ActionJob){}, m.completionHandlers...)
		m.mu.RUnlock()
		for _, handler := range handlers {
			handler(JobSnapshot(job))
		}
	}()

	switch job.Action {
	case "pull":
		success, exitCode := runComposeJob(engine, project, job, timeoutSecs, composePullArgs(project)...)
		updateJob(job, func(j *ActionJob) {
			j.Success = success
			j.ExitCode = exitCode
		})
	case "up":
		if preflight := engine.CheckComposeServiceIdentity(project); !preflight.Success {
			appendJobOutput(job, preflight.Output)
			updateJob(job, func(j *ActionJob) {
				j.Success = false
				j.ExitCode = preflight.ExitCode
				j.Error = "compose service identity preflight failed"
			})
			break
		}
		success, exitCode := runComposeJob(engine, project, job, timeoutSecs, "up", "-d")
		updateJob(job, func(j *ActionJob) {
			j.Success = success
			j.ExitCode = exitCode
		})
	case "down":
		success, exitCode := runComposeJob(engine, project, job, timeoutSecs, "down")
		updateJob(job, func(j *ActionJob) {
			j.Success = success
			j.ExitCode = exitCode
		})
	case "restart":
		success, exitCode := runComposeJob(engine, project, job, timeoutSecs, "restart")
		updateJob(job, func(j *ActionJob) {
			j.Success = success
			j.ExitCode = exitCode
		})
	case "status":
		success, exitCode := runComposeJob(engine, project, job, 300, "ps")
		updateJob(job, func(j *ActionJob) {
			j.Success = success
			j.ExitCode = exitCode
		})
	case "update":
		runUpdateJob(engine, project, job, timeoutSecs)
	case "check":
		runCheckJob(m.store, engine, project, job, timeoutSecs)
	}
	if !JobSnapshot(job).Success {
		updateJob(job, func(j *ActionJob) {
			j.Status = "failed"
		})
	}
}

type projectUpdateStatusSaver interface {
	SaveProjectUpdateStatus(context.Context, string, ProjectUpdateStatus) error
}

func runCheckJob(store JobStore, engine *Engine, project *Project, job *ActionJob, timeoutSecs int) {
	ctx := context.Background()
	if timeoutSecs > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Duration(timeoutSecs)*time.Second)
		defer cancel()
	}

	status := engine.CheckProjectUpdates(ctx, project)
	if saver, ok := store.(projectUpdateStatusSaver); ok {
		if err := saver.SaveProjectUpdateStatus(ctx, project.Name, status); err != nil {
			status.Error = fmt.Sprintf("save update-check result: %v", err)
		}
	}
	encoded, _ := json.MarshalIndent(status, "", "  ")
	appendJobOutput(job, "=== check updates ===\n"+string(encoded)+"\n")
	updateJob(job, func(j *ActionJob) {
		j.Success = status.Error == ""
		if j.Success {
			j.ExitCode = 0
			return
		}
		j.ExitCode = 1
		j.Error = status.Error
	})
}

func (m *JobManager) save(job *ActionJob) error {
	if m.store == nil {
		return nil
	}
	return m.store.SaveJob(context.Background(), job)
}

func runUpdateJob(engine *Engine, project *Project, job *ActionJob, timeoutSecs int) {
	if engine.HasHook("post", "update", project.Name) {
		appendJobOutput(job, "=== update hook ===\n")
		path := engine.hookPath("post", "update", project.Name)
		success, exitCode := runCommandJob(job, project.Dir, timeoutSecs, path, project.Name, project.Dir)
		updateJob(job, func(j *ActionJob) {
			j.Success = success
			j.ExitCode = exitCode
		})
		if success {
			appendJobOutput(job, engine.cleanupAfterHook(project))
		}
		return
	}
	if preflight := engine.CheckComposeServiceIdentity(project); !preflight.Success {
		appendJobOutput(job, "=== compose service identity preflight ===\n"+preflight.Output)
		updateJob(job, func(j *ActionJob) {
			j.Success = false
			j.ExitCode = preflight.ExitCode
			j.Error = "compose service identity preflight failed"
		})
		return
	}

	appendJobOutput(job, "=== docker compose pull ===\n")
	pullOK, pullExit := runComposeJob(engine, project, job, timeoutSecs, composePullArgs(project)...)
	if !pullOK {
		updateJob(job, func(j *ActionJob) {
			j.Success = false
			j.ExitCode = pullExit
		})
		return
	}
	appendJobOutput(job, "\n=== docker compose up -d ===\n")
	upOK, upExit := runComposeJob(engine, project, job, timeoutSecs, "up", "-d")
	if !upOK {
		updateJob(job, func(j *ActionJob) {
			j.Success = false
			j.ExitCode = upExit
		})
		return
	}
	appendJobOutput(job, "\n=== verify update ===\n")
	verification := engine.VerifyUpdate(project)
	appendJobOutput(job, verification.Output)
	if verification.Success {
		appendJobOutput(job, engine.cleanupAfterUpdate())
	}
	updateJob(job, func(j *ActionJob) {
		j.Success = verification.Success
		j.ExitCode = verification.ExitCode
		if !verification.Success {
			j.Error = "post-update container verification failed"
		}
	})
}

func runComposeJob(engine *Engine, project *Project, job *ActionJob, timeoutSecs int, args ...string) (bool, int) {
	pname := engine.getProjectName(project.Name)
	composeArgs := []string{"compose"}
	composeArgs = append(composeArgs, composeFileArgs(project)...)
	composeArgs = append(composeArgs, "-p", pname)
	composeArgs = append(composeArgs, args...)
	return runCommandJob(job, project.Dir, timeoutSecs, "docker", composeArgs...)
}

func runCommandJob(job *ActionJob, dir string, timeoutSecs int, name string, args ...string) (bool, int) {
	ctx, cancel := commandJobContext(timeoutSecs)
	defer cancel()

	// Callers pass fixed Docker commands or validated hook paths; arguments are not shell-expanded.
	cmd := exec.CommandContext(ctx, name, args...) // nosemgrep: go.lang.security.audit.dangerous-exec-command.dangerous-exec-command
	cmd.Dir = dir
	if job != nil && job.Project != "" {
		cmd.Env = projectComposeEnv(&Project{Name: job.Project, Dir: dir})
	} else {
		cmd.Env = append(cmd.Environ(), "COMPOSE_PROGRESS=plain")
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		setJobError(job, err.Error())
		appendJobOutput(job, err.Error()+"\n")
		return false, 1
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		setJobError(job, err.Error())
		appendJobOutput(job, err.Error()+"\n")
		return false, 1
	}

	if err := cmd.Start(); err != nil {
		setJobError(job, err.Error())
		appendJobOutput(job, err.Error()+"\n")
		return false, 1
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go copyJobOutput(job, stdout, &wg)
	go copyJobOutput(job, stderr, &wg)

	err = cmd.Wait()
	wg.Wait()

	if ctx.Err() == context.DeadlineExceeded {
		msg := fmt.Sprintf("%s timed out after %s", commandLabel(name, args), time.Duration(timeoutSecs)*time.Second)
		setJobError(job, msg)
		appendJobOutput(job, "\n"+msg+"\n")
		if commandLabel(name, args) == "docker compose pull" {
			appendJobOutput(job, "Large images can need more time. Raise this schedule's or action's timeout, or use 0 for no limit.\n")
		}
		return false, 1
	}
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			// Record why it failed. Without this the job showed "failed" with
			// no reason and the cause (for example "no space left on device")
			// was buried in thousands of progress lines.
			if JobSnapshot(job).Error == "" {
				msg := fmt.Sprintf("%s failed (exit %d)", commandLabel(name, args), exitErr.ExitCode())
				if reason := commandFailureReason(JobSnapshot(job).Output); reason != "" {
					msg += ": " + reason
				}
				setJobError(job, msg)
			}
			return false, exitErr.ExitCode()
		}
		setJobError(job, err.Error())
		return false, 1
	}
	return true, 0
}

// commandFailureReason picks the line of command output that best explains a
// failure: the last line that reads like an error, else the last line that is
// not image pull progress.
func commandFailureReason(output string) string {
	lines := strings.Split(output, "\n")
	progress := func(l string) bool {
		for _, marker := range []string{"Downloading", "Extracting", "Waiting", "Verifying Checksum", "Download complete", "Pull complete", "Already exists", "Pulling fs layer", "Pulling", "Pulled", "Creating", "Created", "Starting", "Started", "Running", "Stopping", "Stopped", "Removing", "Removed", "Recreate", "Recreated", "Network", "Volume", "Container"} {
			if strings.Contains(l, marker) && !strings.Contains(strings.ToLower(l), "error") {
				return true
			}
		}
		return false
	}
	errorish := func(l string) bool {
		low := strings.ToLower(l)
		for _, marker := range []string{"error", "failed", "denied", "no space left", "not found", "unauthorized", "toomanyrequests", "invalid", "cannot", "can't", "refused", "timeout", "manifest unknown"} {
			if strings.Contains(low, marker) {
				return true
			}
		}
		return false
	}
	clean := func(l string) string {
		l = strings.TrimSpace(l)
		if len(l) > 240 {
			l = l[:240] + "…"
		}
		return l
	}
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); l != "" && errorish(l) {
			return clean(l)
		}
	}
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); l != "" && !progress(l) && !strings.HasPrefix(l, "===") {
			return clean(l)
		}
	}
	return ""
}

// commandLabel names a job command for timeout messages, for example
// "docker compose pull" or the hook file name, so the operator can tell which
// step hit its limit.
func commandLabel(name string, args []string) string {
	if filepath.Base(name) == "docker" && len(args) > 0 && args[0] == "compose" {
		for i := 1; i < len(args); i++ {
			if args[i] == "-p" {
				if i+2 < len(args) {
					return "docker compose " + args[i+2]
				}
				break
			}
		}
		return "docker compose"
	}
	return filepath.Base(name)
}

func commandJobContext(timeoutSecs int) (context.Context, context.CancelFunc) {
	if timeoutSecs > 0 {
		return context.WithTimeout(context.Background(), time.Duration(timeoutSecs)*time.Second)
	}
	// Pulls can outlast a browser session and take hours for large images.
	// Zero means no deadline for this tracked background job.
	return context.WithCancel(context.Background())
}

func copyJobOutput(job *ActionJob, reader io.Reader, wg *sync.WaitGroup) {
	defer wg.Done()
	buf := make([]byte, 4096)
	for {
		n, err := reader.Read(buf)
		if n > 0 {
			appendJobOutput(job, string(buf[:n]))
		}
		if err != nil {
			return
		}
	}
}

func appendJobOutput(job *ActionJob, text string) {
	job.mu.Lock()
	defer job.mu.Unlock()

	job.Output += text
	const maxOutput = 1024 * 1024
	if len(job.Output) > maxOutput {
		job.Output = job.Output[len(job.Output)-maxOutput:]
	}
}

func JobSnapshot(job *ActionJob) *ActionJob {
	job.mu.RLock()
	defer job.mu.RUnlock()

	cp := &ActionJob{
		ID:        job.ID,
		Project:   job.Project,
		Action:    job.Action,
		Status:    job.Status,
		Success:   job.Success,
		ExitCode:  job.ExitCode,
		Output:    job.Output,
		StartedAt: job.StartedAt,
		EndedAt:   job.EndedAt,
		Duration:  job.Duration,
		Error:     job.Error,
	}
	return cp
}

func updateJob(job *ActionJob, fn func(*ActionJob)) {
	job.mu.Lock()
	defer job.mu.Unlock()
	fn(job)
}

func setJobError(job *ActionJob, msg string) {
	updateJob(job, func(j *ActionJob) {
		j.Error = msg
	})
}

func validJobAction(action string) bool {
	return ValidJobAction(action)
}

func ValidJobAction(action string) bool {
	switch action {
	case "check", "pull", "up", "down", "restart", "status", "update":
		return true
	default:
		return false
	}
}

func ValidScheduleAction(action string) bool {
	return ValidJobAction(action) || action == "prune-system-all"
}

func randomJobID() (string, error) {
	var b [18]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}

func hookExecutable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode()&0111 != 0
}
