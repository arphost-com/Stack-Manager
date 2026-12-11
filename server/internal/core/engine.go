package core

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const inactiveMarker = ".inactive"

const fullSystemPruneTimeout = 30 * time.Minute

// ErrNotFound is returned when a project or resource is not found.
type ErrNotFound struct {
	Msg string
}

func (e *ErrNotFound) Error() string { return e.Msg }

// Engine is the core compose management engine.
type Engine struct {
	RootDir               string
	ExtraRoots            []string
	HooksDir              string
	dockerExec            func(args ...string) (*ExecResult, error)
	dockerExecWithTimeout func(timeout time.Duration, args ...string) (*ExecResult, error)
	hostname              func() (string, error)
	verifyWait            func(time.Duration)
	templateUpdateMu      sync.Mutex
}

// NewEngine creates a new Engine.
func NewEngine(rootDir, hooksDir string) *Engine {
	return &Engine{
		RootDir:               rootDir,
		HooksDir:              hooksDir,
		dockerExec:            DockerExec,
		dockerExecWithTimeout: DockerExecWithTimeout,
		hostname:              os.Hostname,
	}
}

// AllRoots returns the primary root followed by any extra roots.
func (e *Engine) AllRoots() []string {
	roots := []string{e.RootDir}
	for _, r := range e.ExtraRoots {
		r = strings.TrimSpace(r)
		if r != "" && r != e.RootDir {
			roots = append(roots, r)
		}
	}
	return roots
}

// GetProject returns a single project by name. It builds only that project,
// looking in the same places and order as DiscoverProjects, instead of
// discovering every project on the host: building a project queries Docker
// for its containers, images and docs, so the old full discovery made every
// project page and action wait roughly half a second per project on the host.
func (e *Engine) GetProject(name string) (*Project, error) {
	if !validProjectLookupName(name) {
		return nil, &ErrNotFound{Msg: "project not found: " + name}
	}
	var unavailable []string
	for _, root := range e.AllRoots() {
		if _, err := os.Stat(root); err != nil {
			if !os.IsNotExist(err) {
				// Permission errors, a stale NFS handle or a mount that is
				// still coming up do not mean the project is gone.
				unavailable = append(unavailable, root+": "+err.Error())
			}
			continue
		}
		// discoverInRoot lists the root itself first, then its children.
		if filepath.Base(root) == name {
			if cf := composeFileForDir(root); cf != "" {
				p := e.buildProject(root, cf)
				return &p, nil
			}
		}
		dir := filepath.Join(root, name)
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			if cf := composeFileForDir(dir); cf != "" {
				p := e.buildProject(dir, cf)
				return &p, nil
			}
		}
	}
	if len(unavailable) > 0 {
		return nil, fmt.Errorf("project %s: project root unavailable: %s", name, strings.Join(unavailable, "; "))
	}
	if _, err := os.Stat(e.RootDir); os.IsNotExist(err) {
		// A missing root is a host or mount problem, not a deleted project.
		// It must not look like ErrNotFound, because the scheduler disables
		// schedules for projects that are really gone.
		return nil, fmt.Errorf("project %s: root directory does not exist: %s", name, e.RootDir)
	}
	return nil, &ErrNotFound{Msg: "project not found: " + name}
}

// validProjectLookupName rejects names discovery could never produce, so a
// lookup cannot step outside a root.
func validProjectLookupName(name string) bool {
	return name != "" && !strings.HasPrefix(name, ".") && !strings.ContainsAny(name, `/\`) && name == filepath.Base(name)
}

// Pull pulls images for a project.
func (e *Engine) Pull(project *Project, timeout int) *OpResult {
	if e.IsControllerProject(project) {
		return controllerImageActionResult(project, "pull")
	}
	return e.ExecComposeWithTimeout(project, timeout, composePullArgs(project)...)
}

// composePullArgs keeps registry-backed services updatable when a Compose
// project also contains locally built services. Without --ignore-buildable,
// Docker Compose attempts to pull the local image name (for example
// arpvpn:local) and turns an otherwise valid update into a pull failure.
func composePullArgs(project *Project) []string {
	args := []string{"pull"}
	for _, source := range project.ImageSources {
		if source.Build {
			return append(args, "--ignore-buildable")
		}
	}
	return args
}

// Up brings up containers for a project.
func (e *Engine) Up(project *Project) *OpResult {
	if e.IsControllerProject(project) {
		return controllerLifecycleActionResult(project, "up")
	}
	if preflight := e.CheckComposeServiceIdentity(project); !preflight.Success {
		return preflight
	}
	return e.ExecCompose(project, "up", "-d")
}

// Down stops and removes containers for a project.
func (e *Engine) Down(project *Project) *OpResult {
	if e.IsControllerProject(project) {
		return controllerLifecycleActionResult(project, "down")
	}
	return e.ExecCompose(project, "down")
}

// Restart restarts containers for a project.
func (e *Engine) Restart(project *Project) *OpResult {
	if e.IsControllerProject(project) {
		return controllerLifecycleActionResult(project, "restart")
	}
	return e.ExecCompose(project, "restart")
}

// Update performs a full update: if a post-update hook exists, run only that;
// otherwise pull + up.
func (e *Engine) Update(project *Project, timeout int) []OpResult {
	if e.IsControllerProject(project) {
		return []OpResult{*controllerImageActionResult(project, "update")}
	}
	if e.HasHook("post", "update", project.Name) {
		hookResult := e.RunHook("post", "update", project)
		hookResult.Action = "update (hook)"
		if hookResult.Success {
			hookResult.Output += e.cleanupAfterHook(project)
		}
		return []OpResult{*hookResult}
	}
	if preflight := e.CheckComposeServiceIdentity(project); !preflight.Success {
		return []OpResult{*preflight}
	}

	var results []OpResult
	pullResult := e.Pull(project, timeout)
	pullResult.Action = "pull"
	results = append(results, *pullResult)

	if pullResult.Success {
		upStarted := time.Now()
		upResult := e.Up(project)
		upResult.Action = "up"
		if upResult.Success {
			verification := e.VerifyUpdate(project)
			upResult.Output += "\n=== verify update ===\n" + verification.Output
			upResult.Success = verification.Success
			upResult.ExitCode = verification.ExitCode
			if verification.Success {
				upResult.Output += e.cleanupAfterUpdate()
			}
			upResult.Duration = time.Since(upStarted).Round(time.Millisecond).String()
		}
		results = append(results, *upResult)
	}

	return results
}

// VerifyUpdate checks that Compose services remain stable after an update.
// A successful `up -d` only means Docker accepted the request; a container
// that immediately restarts can still make the application unusable.
func (e *Engine) VerifyUpdate(project *Project) *OpResult {
	wait := e.verifyWait
	if wait == nil {
		wait = time.Sleep
	}
	return e.verifyUpdateServices(project, wait)
}

// Status returns the compose ps output for a project.
func (e *Engine) Status(project *Project) *OpResult {
	return e.ExecCompose(project, "ps")
}

// SetInactive marks or unmarks a project as inactive.
func (e *Engine) SetInactive(name string, inactive bool) error {
	project, err := e.GetProject(name)
	if err != nil {
		return err
	}

	markerPath := filepath.Join(project.Dir, inactiveMarker)

	if inactive {
		f, err := os.Create(markerPath)
		if err != nil {
			return fmt.Errorf("failed to create inactive marker: %w", err)
		}
		f.Close()
	} else {
		if err := os.Remove(markerPath); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("failed to remove inactive marker: %w", err)
		}
	}

	return nil
}

// DeleteProject stops a compose project and removes its directory.
func (e *Engine) DeleteProject(name string, req DeleteProjectRequest) (*OpResult, error) {
	project, err := e.GetProject(name)
	if err != nil {
		return nil, err
	}
	if req.ConfirmName != project.Name {
		return nil, fmt.Errorf("confirmation must exactly match project name")
	}
	if !project.Inactive {
		return nil, fmt.Errorf("project must be marked inactive before it can be deleted")
	}
	projectAbs, err := filepath.Abs(project.Dir)
	if err != nil {
		return nil, err
	}
	var containingRoot string
	var projectRel string
	for _, root := range e.AllRoots() {
		rootAbs, err := filepath.Abs(root)
		if err != nil {
			continue
		}
		if projectAbs == rootAbs {
			return nil, fmt.Errorf("refusing to delete the configured Docker root")
		}
		rel, err := filepath.Rel(rootAbs, projectAbs)
		if err != nil || rel == "." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || rel == ".." || filepath.IsAbs(rel) {
			continue
		}
		if !strings.Contains(rel, string(os.PathSeparator)) {
			containingRoot = rootAbs
			projectRel = rel
			break
		}
	}
	if containingRoot == "" {
		return nil, fmt.Errorf("project directory is outside the configured Docker roots")
	}

	result := &OpResult{
		Project: project.Name,
		Action:  "delete",
		Success: true,
	}
	if req.StopFirst {
		// Skip compose down entirely if the project has no running
		// containers. This is the common case for stale directories left
		// over from a rename or import - the compose file often has
		// unresolvable ${REQUIRED} env vars because the sibling .env is
		// gone, and `docker compose down` fails at interpolation before
		// even checking that there is nothing to stop. Blocking Delete on
		// that failure meant operators could not remove a directory that
		// had no containers running anyway.
		containers, _ := e.getContainers(project.Name)
		if len(containers) > 0 {
			down := e.Down(project)
			result.Output += "=== docker compose down ===\n" + down.Output + "\n"
			if !down.Success {
				result.Success = false
				result.ExitCode = down.ExitCode
				return result, fmt.Errorf("compose down failed")
			}
		} else {
			result.Output += "=== docker compose down ===\nno running containers, skipping\n"
		}
	}
	if err := e.removeProjectDirectory(projectAbs, containingRoot, projectRel); err != nil {
		result.Success = false
		result.ExitCode = 1
		result.Output += err.Error() + "\n"
		return result, err
	}
	result.Output += "deleted directory: " + projectAbs + "\n"
	return result, nil
}

// removeProjectDirectory deletes a validated direct child of a configured
// Docker root. Production controllers run as an unprivileged host UID, while a
// managed container may legitimately create root-owned or service-owned files.
// The controller already has Docker-daemon authority, so use its current,
// locally available image as a short-lived root helper instead of making the
// long-running API process root. Only the validated Docker root is mounted and
// the helper has no network access.
func (e *Engine) removeProjectDirectory(projectAbs, rootAbs, projectRel string) error {
	dockerExec := e.dockerExec
	if dockerExec == nil {
		dockerExec = DockerExec
	}
	hostname := e.hostname
	if hostname == nil {
		hostname = os.Hostname
	}

	containerID, err := hostname()
	containerID = strings.TrimSpace(containerID)
	if err != nil || !looksLikeContainerID(containerID) {
		return os.RemoveAll(projectAbs)
	}

	inspect, inspectErr := dockerExec("inspect", "--format", "{{.Image}}", containerID)
	if inspectErr != nil {
		return fmt.Errorf("privileged deletion helper unavailable: cannot inspect controller container: %w", inspectErr)
	}
	if inspect == nil {
		return fmt.Errorf("privileged deletion helper unavailable: controller inspection returned no result")
	}
	imageID := strings.TrimSpace(inspect.Stdout)
	if !validDockerImageID(imageID) {
		return fmt.Errorf("privileged deletion helper unavailable: controller image ID was invalid")
	}

	target := filepath.Join("/managed-root", projectRel)
	remove, removeErr := dockerExec(
		"run", "--rm", "--pull=never", "--user", "0:0",
		"--network", "none", "--read-only", "--pids-limit", "64",
		"--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER",
		"--security-opt", "no-new-privileges",
		"--mount", "type=bind,source="+rootAbs+",target=/managed-root",
		"--entrypoint", "/bin/rm", imageID,
		"-rf", "--", target,
	)
	if removeErr != nil {
		return deletionHelperError(removeErr, remove)
	}
	if _, err := os.Lstat(projectAbs); err == nil {
		return fmt.Errorf("privileged deletion helper exited successfully but the project directory still exists")
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("cannot verify project directory removal: %w", err)
	}
	return nil
}

func deletionHelperError(runErr error, result *ExecResult) error {
	if result != nil {
		detail := strings.TrimSpace(result.Stderr)
		if detail == "" {
			detail = strings.TrimSpace(result.Stdout)
		}
		if detail != "" {
			return fmt.Errorf("privileged deletion helper failed: %s", detail)
		}
	}
	return fmt.Errorf("privileged deletion helper failed: %w", runErr)
}

func looksLikeContainerID(value string) bool {
	if len(value) < 12 || len(value) > 64 {
		return false
	}
	for _, c := range value {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func validDockerImageID(value string) bool {
	if !strings.HasPrefix(value, "sha256:") || len(value) != len("sha256:")+64 {
		return false
	}
	return looksLikeContainerID(strings.TrimPrefix(value, "sha256:"))
}

// Prune runs a selected Docker prune command.
func (e *Engine) Prune(mode string) *OpResult {
	mode = strings.TrimSpace(strings.ToLower(mode))
	if mode == "" {
		mode = "safe"
	}
	result := &OpResult{
		Project: "(system)",
		Action:  "prune:" + mode,
	}

	var outputs []string
	run := func(label string, timeout time.Duration, args ...string) bool {
		dockerExecWithTimeout := e.dockerExecWithTimeout
		var cmdResult *ExecResult
		if dockerExecWithTimeout != nil {
			cmdResult, _ = dockerExecWithTimeout(timeout, args...)
		} else {
			dockerExec := e.dockerExec
			if dockerExec == nil {
				dockerExec = DockerExec
			}
			cmdResult, _ = dockerExec(args...)
		}
		if cmdResult == nil {
			outputs = append(outputs, "=== "+label+" ===\nfailed to run command")
			return false
		}
		outputs = append(outputs, "=== "+label+" ===\n"+cmdResult.Stdout+cmdResult.Stderr)
		if cmdResult.ExitCode != 0 {
			result.ExitCode = cmdResult.ExitCode
			return false
		}
		return true
	}
	success := true
	switch mode {
	case "safe":
		success = run("Image Prune", 2*time.Minute, "image", "prune", "-f") && success
		success = run("Network Prune", 2*time.Minute, "network", "prune", "-f") && success
		success = run("Volume Prune", 2*time.Minute, "volume", "prune", "-f") && success
	case "system":
		success = run("System Prune", 2*time.Minute, "system", "prune", "-f")
	case "system-all":
		success = run("System Prune All", fullSystemPruneTimeout, "system", "prune", "--all", "--volumes", "-f")
	case "images":
		success = run("Image Prune All", 2*time.Minute, "image", "prune", "--all", "-f")
	case "volumes":
		success = run("Volume Prune", 2*time.Minute, "volume", "prune", "-f")
	case "networks":
		success = run("Network Prune", 2*time.Minute, "network", "prune", "-f")
	case "builder":
		success = run("Builder Prune", 2*time.Minute, "builder", "prune", "--all", "-f")
	default:
		result.Success = false
		result.ExitCode = 1
		result.Output = "unsupported prune mode: " + mode + "\n"
		return result
	}
	result.Output = joinOutputs(outputs)
	result.Success = success
	return result
}

func joinOutputs(parts []string) string {
	out := ""
	for _, p := range parts {
		out += p + "\n"
	}
	return out
}
