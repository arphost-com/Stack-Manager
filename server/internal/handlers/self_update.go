package handlers

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/arphost-com/Stack-Manager/server/internal/core"
	"github.com/arphost-com/Stack-Manager/server/internal/middleware"
	"github.com/arphost-com/Stack-Manager/server/internal/version"
)

// Self-update pulls the latest code and rebuilds the controller's own stack,
// via the same privileged chroot /host helper pattern as GPU/OS setup. The
// rebuild is detached on the host so it survives the server/web containers
// restarting mid-update.
const (
	updateHelperPath  = "/usr/local/sbin/stack-manager-update"
	updateHelperImage = "alpine:3.22"
	updateTimeout     = 60 * time.Second
	progressTimeout   = 20 * time.Second
)

var errUpdateHelperMissing = errors.New("host helper not installed at " + updateHelperPath)

type SelfUpdateHandler struct {
	baseImagePrefix string
}

func NewSelfUpdateHandler() *SelfUpdateHandler {
	return &SelfUpdateHandler{baseImagePrefix: os.Getenv("BASE_IMAGE_PREFIX")}
}

func (h *SelfUpdateHandler) runHelper(ctx context.Context, sub string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, updateTimeout)
	defer cancel()
	dockerArgs := []string{
		"run", "--rm",
		"--privileged",
		"--network=host",
		"--pid=host",
		"-v", "/:/host",
		"-e", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		h.baseImagePrefix + updateHelperImage,
		"chroot", "/host",
		updateHelperPath, sub,
	}
	cmd := exec.CommandContext(ctx, "docker", dockerArgs...) //nolint:gosec // helper path + sub are constants
	cmd.Env = core.HostHelperEnv()
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	out := stdout.String()
	if err != nil {
		combined := stderr.String() + " " + out
		if strings.Contains(combined, updateHelperPath) &&
			(strings.Contains(combined, "No such file") || strings.Contains(combined, "not found") || strings.Contains(combined, "can't execute")) {
			return out, errUpdateHelperMissing
		}
		return out + "\n" + stderr.String(), err
	}
	return out, nil
}

func updateHelperHint() string {
	return "One-time host setup:\nsudo install -m 750 scripts/stack-manager-update.sh " + updateHelperPath
}

// Status reports the deploy branch and how many commits behind upstream it is.
func (h *SelfUpdateHandler) Status(w http.ResponseWriter, r *http.Request) {
	if !middleware.RequireAdmin(w, r) {
		return
	}
	out, err := h.runHelper(r.Context(), "status")
	if errors.Is(err, errUpdateHelperMissing) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"helper_installed": false, "helper_hint": updateHelperHint()})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	res := map[string]interface{}{"helper_installed": true}
	var changes []string
	for _, line := range strings.Split(out, "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok {
			// Multiple change= lines (one per pending commit) collect into a list;
			// everything else is a single scalar field.
			if k == "change" {
				if v != "" {
					changes = append(changes, v)
				}
				continue
			}
			res[k] = v
		}
	}
	res["changes"] = changes
	writeJSON(w, http.StatusOK, res)
}

// Progress returns the current or most recent detached self-update log. It
// uses fixed host commands instead of a new helper subcommand so upgrading
// from an older release can show progress before the installed helper itself
// has been refreshed by deploy.sh.
func (h *SelfUpdateHandler) Progress(w http.ResponseWriter, r *http.Request) {
	if !middleware.RequireAdmin(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), progressTimeout)
	defer cancel()

	statusOut, _ := h.runHostCommand(ctx, "systemctl", "is-active", "stack-manager-selfupdate.service")
	running := strings.TrimSpace(statusOut) == "active"
	output, err := h.runHostCommand(ctx, "tail", "-n", "500", "/var/log/stack-manager-update.log")
	if err != nil {
		if strings.Contains(output, "No such file") || strings.Contains(output, "cannot open") {
			output = ""
		} else {
			writeError(w, http.StatusInternalServerError, strings.TrimSpace(output))
			return
		}
	}
	response := map[string]interface{}{
		"running": running,
		"output":  strings.TrimSpace(output),
		"version": version.Full(),
	}
	if progressErr := selfUpdateProgressError(output, version.Full(), running); progressErr != "" {
		response["error"] = progressErr
	}
	writeJSON(w, http.StatusOK, response)
}

var rebuildingAtPattern = regexp.MustCompile(`(?m)^rebuilding at ([0-9a-f]{7,40})\s*$`)

func selfUpdateProgressError(output, runningVersion string, running bool) string {
	if running {
		return ""
	}
	trimmed := strings.TrimSpace(output)
	if trimmed == "" {
		return ""
	}
	for _, line := range strings.Split(trimmed, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "ERROR:") {
			return line
		}
	}
	matches := rebuildingAtPattern.FindStringSubmatch(trimmed)
	if len(matches) == 2 && !strings.HasSuffix(strings.TrimSpace(runningVersion), "+"+matches[1]) {
		return "self-update rebuilt commit " + matches[1] + ", but the running Stack Manager reports " + strings.TrimSpace(runningVersion)
	}
	if strings.Contains(trimmed, "self-update starting") && !strings.Contains(trimmed, "self-update done") {
		return "self-update ended before recording successful completion"
	}
	return ""
}

func (h *SelfUpdateHandler) runHostCommand(ctx context.Context, args ...string) (string, error) {
	return h.hostCommand(ctx, false, args...)
}

// hostCommand runs a fixed command chrooted into the host. writable mounts the
// host root read-write; only the update-history archive step needs that.
func (h *SelfUpdateHandler) hostCommand(ctx context.Context, writable bool, args ...string) (string, error) {
	mount := "/:/host:ro"
	if writable {
		mount = "/:/host"
	}
	dockerArgs := []string{
		"run", "--rm",
		"--privileged",
		"--network=host",
		"--pid=host",
		"-v", mount,
		h.baseImagePrefix + updateHelperImage,
		"chroot", "/host",
	}
	dockerArgs = append(dockerArgs, args...)
	cmd := exec.CommandContext(ctx, "docker", dockerArgs...) //nolint:gosec // every caller supplies fixed command arguments
	cmd.Env = core.HostHelperEnv()
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err != nil {
		return stdout.String() + "\n" + stderr.String(), err
	}
	return stdout.String(), nil
}

// Update kicks off a detached pull + rebuild of the controller's own stack.
func (h *SelfUpdateHandler) Update(w http.ResponseWriter, r *http.Request) {
	if !middleware.RequireAdmin(w, r) {
		return
	}
	h.archiveLastUpdateLog(r.Context())
	out, err := h.runHelper(r.Context(), "update")
	if errors.Is(err, errUpdateHelperMissing) {
		writeError(w, http.StatusBadRequest, updateHelperHint())
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"started": true,
		"output":  strings.TrimSpace(out),
		"note":    "Update is running in the background on the host. The dashboard will briefly restart; reconnect in a few minutes.",
	})
}

// Update history. The host helper writes every run to the same log file, so
// before a new run starts the server copies the previous log into a dated
// history directory. Doing it here instead of in the helper means hosts whose
// installed helper predates this change still keep history: the UI self-update
// path does not refresh /usr/local/sbin helpers, only deploy.sh does.
const (
	updateLogPath      = "/var/log/stack-manager-update.log"
	updateHistoryDir   = "/var/log/stack-manager-update"
	updateHistoryKeep  = 30
	updateRunIDLayout  = "20060102T150405Z"
	updateRunCurrentID = "current"
)

var updateRunIDPattern = regexp.MustCompile(`^(current|[0-9]{8}T[0-9]{6}Z)$`)

// The archive copies the last run under the log's own modification time (the
// time that run last wrote, i.e. when it ended), skips a copy that already
// exists, and keeps only the newest updateHistoryKeep runs.
const updateArchiveScript = `l=` + updateLogPath + `; d=` + updateHistoryDir + `
[ -s "$l" ] || exit 0
mkdir -p "$d" && chmod 750 "$d"
n=$(date -u -r "$l" +%Y%m%dT%H%M%SZ)
[ -e "$d/$n.log" ] || cp "$l" "$d/$n.log"
ls -1t "$d"/*.log 2>/dev/null | tail -n +31 | xargs -r rm -f`

// One line per run: id|time|result|commit. "current" is the live log (the
// latest run, or the one in progress).
const updateHistoryScript = `l=` + updateLogPath + `; d=` + updateHistoryDir + `
row() {
  r=unknown
  if grep -q '^ERROR:' "$1"; then r=failed
  elif grep -q 'self-update done' "$1"; then r=ok
  elif grep -q 'self-update starting' "$1"; then r=incomplete; fi
  sha=$(sed -n 's/^rebuilding at \([0-9a-f]*\).*/\1/p' "$1" | tail -1)
  echo "$2|$(date -u -r "$1" +%Y%m%dT%H%M%SZ)|$r|$sha"
}
[ -s "$l" ] && row "$l" current
for f in $(ls -1t "$d"/*.log 2>/dev/null); do row "$f" "$(basename "$f" .log)"; done
exit 0`

func (h *SelfUpdateHandler) archiveLastUpdateLog(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, progressTimeout)
	defer cancel()
	statusOut, _ := h.runHostCommand(ctx, "systemctl", "is-active", "stack-manager-selfupdate.service")
	if strings.TrimSpace(statusOut) == "active" {
		return // the running update still owns the log
	}
	// History is best effort; never block an update on it.
	_, _ = h.hostCommand(ctx, true, "sh", "-c", updateArchiveScript)
}

// UpdateRun is one self-update run in the history list.
type UpdateRun struct {
	ID      string `json:"id"`
	Time    string `json:"time"`
	Result  string `json:"result"`
	Commit  string `json:"commit,omitempty"`
	Current bool   `json:"current"`
	Running bool   `json:"running"`
}

func parseUpdateHistory(output string, running bool) []UpdateRun {
	runs := []UpdateRun{}
	seen := map[string]bool{}
	var current *UpdateRun
	for _, line := range strings.Split(output, "\n") {
		parts := strings.Split(strings.TrimSpace(line), "|")
		if len(parts) != 4 || !updateRunIDPattern.MatchString(parts[0]) {
			continue
		}
		ts, err := time.Parse(updateRunIDLayout, parts[1])
		if err != nil {
			continue
		}
		run := UpdateRun{ID: parts[0], Time: ts.UTC().Format(time.RFC3339), Result: parts[2], Commit: parts[3]}
		if run.ID == updateRunCurrentID {
			run.Current = true
			if running {
				run.Running = true
				run.Result = "running"
			}
			current = &run
			seen[parts[1]] = true
			runs = append(runs, run)
			continue
		}
		// The live log and its archived copy are the same run until the next
		// update starts; list it once, as the live entry.
		if current != nil && seen[run.ID] {
			continue
		}
		seen[run.ID] = true
		runs = append(runs, run)
	}
	sort.SliceStable(runs, func(i, j int) bool { return runs[i].Time > runs[j].Time })
	return runs
}

// History lists past self-update runs, newest first.
func (h *SelfUpdateHandler) History(w http.ResponseWriter, r *http.Request) {
	if !middleware.RequireAdmin(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), progressTimeout)
	defer cancel()
	statusOut, _ := h.runHostCommand(ctx, "systemctl", "is-active", "stack-manager-selfupdate.service")
	out, err := h.runHostCommand(ctx, "sh", "-c", updateHistoryScript)
	if err != nil {
		writeError(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"runs": parseUpdateHistory(out, strings.TrimSpace(statusOut) == "active"),
		"keep": updateHistoryKeep,
	})
}

// HistoryRun returns the log of one self-update run.
func (h *SelfUpdateHandler) HistoryRun(w http.ResponseWriter, r *http.Request) {
	if !middleware.RequireAdmin(w, r) {
		return
	}
	id := chi.URLParam(r, "run")
	if !updateRunIDPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid update run id")
		return
	}
	path := updateLogPath
	if id != updateRunCurrentID {
		path = updateHistoryDir + "/" + id + ".log"
	}
	ctx, cancel := context.WithTimeout(r.Context(), progressTimeout)
	defer cancel()
	out, err := h.runHostCommand(ctx, "tail", "-n", "3000", path)
	if err != nil {
		if strings.Contains(out, "No such file") || strings.Contains(out, "cannot open") {
			writeError(w, http.StatusNotFound, "update run not found")
			return
		}
		writeError(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"id": id, "output": strings.TrimSpace(out)})
}
