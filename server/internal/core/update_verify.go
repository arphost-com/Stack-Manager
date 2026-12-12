package core

import (
	"context"
	"fmt"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"
)

type updateServiceState struct {
	name          string
	state         string
	health        string
	exitCode      int
	restarts      int
	restartPolicy string
}

// updateServiceStates reads only the Docker fields needed for post-update
// verification. In particular, it never reads container environment values.
func (e *Engine) updateServiceStates(project *Project) (map[string]updateServiceState, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	filter := "label=com.docker.compose.project=" + e.getProjectName(project.Name)
	idsOut, err := exec.CommandContext(ctx, "docker", "ps", "-a", "--filter", filter, "--format", "{{.ID}}").Output()
	if err != nil {
		return nil, fmt.Errorf("unable to list project containers: %w", err)
	}
	ids := strings.Fields(string(idsOut))
	if len(ids) == 0 {
		return nil, fmt.Errorf("no project containers exist after Compose up")
	}
	args := append([]string{"inspect", "--format", `{{.Name}}|{{.State.Status}}|{{.State.ExitCode}}|{{.RestartCount}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}`}, ids...)
	out, err := exec.CommandContext(ctx, "docker", args...).Output()
	if err != nil {
		return nil, fmt.Errorf("unable to inspect project container state: %w", err)
	}
	states := make(map[string]updateServiceState, len(ids))
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		parts := strings.Split(line, "|")
		if len(parts) != 6 {
			return nil, fmt.Errorf("unexpected Docker container state response")
		}
		exitCode, exitErr := strconv.Atoi(parts[2])
		restarts, restartErr := strconv.Atoi(parts[3])
		if exitErr != nil || restartErr != nil {
			return nil, fmt.Errorf("invalid Docker container state response")
		}
		name := strings.TrimPrefix(parts[0], "/")
		states[name] = updateServiceState{name, parts[1], parts[4], exitCode, restarts, parts[5]}
	}
	if len(states) != len(ids) {
		return nil, fmt.Errorf("incomplete Docker container state response")
	}
	return states, nil
}

func unstableUpdateServices(first, last map[string]updateServiceState) []string {
	var failures []string
	for name, current := range last {
		initial, existed := first[name]
		if !existed {
			failures = append(failures, name+": container changed during verification")
			continue
		}
		if current.restarts > initial.restarts {
			failures = append(failures, fmt.Sprintf("%s: restarted %d time(s) after Compose up", name, current.restarts-initial.restarts))
			continue
		}
		if current.state == "exited" && current.exitCode == 0 && current.restartPolicy == "no" {
			continue // Completed one-shot init service.
		}
		if current.state != "running" {
			failures = append(failures, name+": "+current.state)
		} else if current.health == "unhealthy" || current.health == "starting" {
			failures = append(failures, name+": "+current.health)
		}
	}
	for name := range first {
		if _, exists := last[name]; !exists {
			failures = append(failures, name+": disappeared during verification")
		}
	}
	sort.Strings(failures)
	return failures
}

const (
	// updateVerifySettle is the delay before the second sample that catches
	// restart loops.
	updateVerifySettle = 30 * time.Second
	// updateVerifyHealthPoll and updateVerifyHealthWait bound how long verification
	// keeps waiting for a healthcheck that is still in its start period.
	updateVerifyHealthPoll = 10 * time.Second
	updateVerifyHealthWait = 5 * time.Minute
)

// onlyHealthStarting reports whether every failure is a healthcheck that is
// still starting, meaning the service may yet become healthy.
func onlyHealthStarting(failures []string) bool {
	return allFailuresHaveSuffix(failures, ": starting")
}

// onlyHealthPending reports whether every failure is a healthcheck that is
// starting or unhealthy on a container that is still running and has not
// restarted. Docker marks a service unhealthy after a few failed probes even
// when the app is only slow to boot (seerr on theater, 2026-12-12), and it
// turns healthy again on its own, so keep sampling instead of failing at once.
func onlyHealthPending(failures []string) bool {
	return allFailuresHaveSuffix(failures, ": starting", ": unhealthy")
}

func allFailuresHaveSuffix(failures []string, suffixes ...string) bool {
	if len(failures) == 0 {
		return false
	}
	for _, failure := range failures {
		matched := false
		for _, suffix := range suffixes {
			if strings.HasSuffix(failure, suffix) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func (e *Engine) verifyUpdateServices(project *Project, wait func(time.Duration)) *OpResult {
	start := time.Now()
	result := &OpResult{Project: project.Name, Action: "verify update", ExitCode: 1}
	first, err := e.updateServiceStates(project)
	if err == nil {
		// A container already restarting, dead, or exited unsuccessfully is
		// conclusively unstable; do not make the operator wait another 30 seconds.
		for _, service := range first {
			if service.state == "restarting" || service.state == "dead" || service.state == "paused" || (service.state == "exited" && service.exitCode != 0) {
				result.Output = "Post-update container verification failed:\n" + strings.Join(unstableUpdateServices(first, first), "\n") + "\n"
				result.Duration = time.Since(start).Round(time.Millisecond).String()
				return result
			}
		}
		// A short-lived "running" state is not sufficient for restart loops. The
		// second sample catches a service that Docker repeatedly restarts.
		wait(updateVerifySettle)
		waited := updateVerifySettle
		var last map[string]updateServiceState
		last, err = e.updateServiceStates(project)
		// Slow services (GitLab, Pi-hole, seerr) are still in their healthcheck
		// start period after the settle delay, or briefly unhealthy while they
		// boot. Keep sampling while the only problem is the healthcheck, so a
		// healthy update is not reported failed.
		for err == nil && waited < updateVerifyHealthWait && onlyHealthPending(unstableUpdateServices(first, last)) {
			wait(updateVerifyHealthPoll)
			waited += updateVerifyHealthPoll
			last, err = e.updateServiceStates(project)
		}
		if err == nil {
			failures := unstableUpdateServices(first, last)
			if len(failures) > 0 {
				if onlyHealthStarting(failures) {
					failures = append(failures, fmt.Sprintf("healthcheck still starting after %s", waited))
				} else if onlyHealthPending(failures) {
					failures = append(failures, fmt.Sprintf("healthcheck still failing after %s", waited))
				}
				result.Output = "Post-update container verification failed:\n" + strings.Join(failures, "\n") + "\n"
			} else {
				result.Success = true
				result.ExitCode = 0
				result.Output = "Post-update containers stayed running or completed as one-shot services; application readiness still requires a service smoke test.\n"
			}
		}
	}
	if err != nil {
		result.Output = "Post-update container verification could not complete: " + err.Error() + "\n"
	}
	result.Duration = time.Since(start).Round(time.Millisecond).String()
	return result
}
