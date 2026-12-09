package handlers

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/arphost-com/Stack-Manager/server/internal/core"
	"github.com/arphost-com/Stack-Manager/server/internal/storage"
	"github.com/go-chi/chi/v5"
)

type ScheduleHandler struct {
	Store     *storage.Store
	Scheduler *core.ScheduleManager
}

func NewScheduleHandler(store *storage.Store, scheduler *core.ScheduleManager) *ScheduleHandler {
	return &ScheduleHandler{Store: store, Scheduler: scheduler}
}

func (h *ScheduleHandler) List(w http.ResponseWriter, r *http.Request) {
	schedules, err := h.Store.ListSchedules(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, schedules)
}

func (h *ScheduleHandler) History(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 500 {
			writeError(w, http.StatusBadRequest, "limit must be between 1 and 500")
			return
		}
		limit = value
	}
	runs, err := h.Store.ListScheduleRuns(r.Context(), limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, runs)
}

func (h *ScheduleHandler) Save(w http.ResponseWriter, r *http.Request) {
	var req core.UpdateScheduleRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	normalizeSchedule(&req)
	if err := validateSchedule(req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	schedule, err := h.Store.SaveSchedule(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, schedule)
}

func (h *ScheduleHandler) Delete(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64Param(r, "scheduleID")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := h.Store.DeleteSchedule(r.Context(), id); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "schedule not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"deleted": true})
}

func (h *ScheduleHandler) RunNow(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64Param(r, "scheduleID")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	schedule, err := h.Store.GetSchedule(r.Context(), id)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "schedule not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if h.Scheduler == nil {
		writeError(w, http.StatusInternalServerError, "scheduler is not running")
		return
	}
	if err := h.Scheduler.RunNow(r.Context(), *schedule); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	updated, err := h.Store.GetSchedule(r.Context(), id)
	if err != nil {
		writeJSON(w, http.StatusAccepted, schedule)
		return
	}
	writeJSON(w, http.StatusAccepted, updated)
}

type AgentHandler struct {
	Store      *storage.Store
	HTTPClient *http.Client
}

func NewAgentHandler(store *storage.Store) *AgentHandler {
	return &AgentHandler{
		Store: store,
		// Inbound agents present the same self-signed TLS cert as controllers, so
		// this client must tolerate it (like the agent-proxy / peer clients) or
		// the /agent/v1 fetch fails with "certificate is valid for 127.0.0.1".
		HTTPClient: &http.Client{
			Timeout: 30 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: &tls.Config{ // nosemgrep: problem-based-packs.insecure-transport.go-stdlib.bypass-tls-verification.bypass-tls-verification
					InsecureSkipVerify: true,
					MinVersion:         tls.VersionTLS13,
				},
			},
		},
	}
}

func (h *AgentHandler) List(w http.ResponseWriter, r *http.Request) {
	agents, err := h.Store.ListAgents(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, agents)
}

func (h *AgentHandler) Save(w http.ResponseWriter, r *http.Request) {
	var req core.ComposeAgentRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.BaseURL = strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	req.Mode = strings.ToLower(strings.TrimSpace(req.Mode))
	if req.Mode == "" {
		if req.BaseURL == "" {
			req.Mode = "callback"
		} else {
			req.Mode = "inbound"
		}
	}
	if req.Name == "" {
		writeError(w, http.StatusBadRequest, "agent name is required")
		return
	}
	switch req.Mode {
	case "callback":
		req.BaseURL = "" // outbound agents phone home; they have no base URL
	case "inbound", "both":
		if req.BaseURL == "" {
			writeError(w, http.StatusBadRequest, "agent URL is required for inbound/both mode")
			return
		}
	case "peer":
		if req.BaseURL == "" {
			writeError(w, http.StatusBadRequest, "controller URL is required for peer mode")
			return
		}
	default:
		writeError(w, http.StatusBadRequest, "agent mode must be callback, inbound, both, or peer")
		return
	}
	if strings.TrimSpace(req.Token) == "" {
		if _, err := h.Store.GetAgentByName(r.Context(), req.Name); err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				writeError(w, http.StatusBadRequest, "agent token is required for new agents")
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	agent, err := h.Store.SaveAgent(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, agent)
}

func (h *AgentHandler) Delete(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64Param(r, "agentID")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := h.Store.DeleteAgent(r.Context(), id); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "agent not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"deleted": true})
}

// EnqueueCommand queues a compose action for a callback agent's project. The
// agent picks it up on its next check-in, runs it, and reports the result.
func (h *AgentHandler) EnqueueCommand(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64Param(r, "agentID")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	agent, err := h.Store.GetAgent(r.Context(), id)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "agent not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	var req core.AgentCommandRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Project = strings.TrimSpace(req.Project)
	req.Action = strings.TrimSpace(req.Action)
	if req.Project == "" {
		writeError(w, http.StatusBadRequest, "project is required")
		return
	}
	switch req.Action {
	case "check", "up", "down", "pull", "update", "restart":
	default:
		writeError(w, http.StatusBadRequest, "action must be check, up, down, pull, update, or restart")
		return
	}
	cmd, err := h.Store.EnqueueAgentCommand(r.Context(), agent.ID, req)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, cmd)
}

// ListCommands returns recent queued commands for an agent (optionally one
// project) with their status and output.
func (h *AgentHandler) ListCommands(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64Param(r, "agentID")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	project := r.URL.Query().Get("project")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	cmds, err := h.Store.ListAgentCommands(r.Context(), id, project, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cmds)
}

func (h *AgentHandler) Projects(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64Param(r, "agentID")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	agent, err := h.Store.GetAgent(r.Context(), id)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "agent not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !agent.Enabled {
		writeError(w, http.StatusBadRequest, "agent is disabled")
		return
	}
	if agent.BaseURL == "" || agent.Mode == "callback" {
		snapshot, err := h.Store.GetAgentProjectSnapshot(r.Context(), agent.ID)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				writeJSON(w, http.StatusOK, []core.Project{})
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, snapshot.Projects)
		return
	}
	// A peer is a full controller reached over its /api/v1 (X-API-Key), not the
	// agent /agent/v1 path — and via peerClient, which tolerates the self-signed
	// cert. Delegating here fixes server-to-server that otherwise fails with a
	// TLS "certificate is valid for 127.0.0.1" error.
	if agent.Mode == "peer" {
		projects, err := fetchPeerProjects(r.Context(), agent, r.URL.RawQuery)
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, projects)
		return
	}
	base, err := url.Parse(agent.BaseURL)
	if err != nil || base.Scheme == "" || base.Host == "" {
		writeError(w, http.StatusBadRequest, "invalid agent URL")
		return
	}
	if base.Scheme != "http" && base.Scheme != "https" {
		writeError(w, http.StatusBadRequest, "agent URL must use http or https")
		return
	}
	path := strings.TrimRight(base.String(), "/") + "/agent/v1/projects"
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, path, nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	req.Header.Set("Authorization", "Bearer "+agent.Token)
	client := h.HTTPClient
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	defer res.Body.Close()
	var envelope struct {
		Status string         `json:"status"`
		Error  string         `json:"error"`
		Data   []core.Project `json:"data"`
	}
	if err := json.NewDecoder(res.Body).Decode(&envelope); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 || envelope.Status == "error" {
		if envelope.Error == "" {
			envelope.Error = res.Status
		}
		writeError(w, http.StatusBadGateway, envelope.Error)
		return
	}
	_ = h.Store.TouchAgent(r.Context(), agent.ID)
	writeJSON(w, http.StatusOK, envelope.Data)
}

func ListStackTemplates(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, core.BuiltinStackTemplates())
}

func GetStackTemplate(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "templateID")
	template, ok := core.GetBuiltinStackTemplate(id)
	if !ok {
		writeError(w, http.StatusNotFound, "template not found")
		return
	}
	writeJSON(w, http.StatusOK, template)
}

func normalizeSchedule(req *core.UpdateScheduleRequest) {
	req.Project = strings.TrimSpace(req.Project)
	req.Action = strings.ToLower(strings.TrimSpace(req.Action))
	if req.Action == "" {
		req.Action = "update"
	}
	if req.Action == "prune-system-all" {
		req.Project = "(system)"
	}
	req.Cadence = strings.ToLower(strings.TrimSpace(req.Cadence))
	if req.Cadence == "" {
		req.Cadence = "interval"
	}
	req.TimeOfDay = strings.TrimSpace(req.TimeOfDay)
	// 0 means no deadline, as it does for manual pull and update jobs; the
	// form defaults new schedules to 300. Rewriting 0 to 300 here made the
	// timeout message's "use 0 for no limit" advice impossible to follow.
	if req.NextRunAt != nil {
		next := req.NextRunAt.UTC().Truncate(time.Second)
		req.NextRunAt = &next
	}
}

func validateSchedule(req core.UpdateScheduleRequest) error {
	if req.Project == "" {
		return errors.New("project is required")
	}
	if !core.ValidScheduleAction(req.Action) {
		return errors.New("invalid action")
	}
	if req.Action == "prune-system-all" {
		if req.Project != "(system)" {
			return errors.New("full system prune must target the host")
		}
		if !req.ConfirmDestructive {
			return errors.New("full system prune requires destructive-action acknowledgement")
		}
	}
	switch req.Cadence {
	case "interval":
		if req.IntervalMinutes < 5 {
			return errors.New("interval must be at least 5 minutes")
		}
	case "daily":
		if !validTimeOfDay(req.TimeOfDay) {
			return errors.New("time_of_day is required for daily cadence (HH:MM)")
		}
	case "weekly":
		if !validTimeOfDay(req.TimeOfDay) {
			return errors.New("time_of_day is required for weekly cadence (HH:MM)")
		}
		if req.DayOfWeek < 0 || req.DayOfWeek > 6 {
			return errors.New("day_of_week must be 0 (Sunday) through 6 (Saturday)")
		}
	case "monthly":
		if !validTimeOfDay(req.TimeOfDay) {
			return errors.New("time_of_day is required for monthly cadence (HH:MM)")
		}
		if req.DayOfMonth < 1 || req.DayOfMonth > 31 {
			return errors.New("day_of_month must be 1 through 31")
		}
	default:
		return errors.New("cadence must be interval, daily, weekly, or monthly")
	}
	if req.TimeoutSeconds < 0 {
		return errors.New("timeout cannot be negative")
	}
	return nil
}

func validTimeOfDay(tod string) bool {
	parts := strings.SplitN(tod, ":", 2)
	if len(parts) != 2 {
		return false
	}
	h, err := strconv.Atoi(parts[0])
	if err != nil || h < 0 || h > 23 {
		return false
	}
	m, err := strconv.Atoi(parts[1])
	if err != nil || m < 0 || m > 59 {
		return false
	}
	return true
}

func parseInt64Param(r *http.Request, name string) (int64, error) {
	raw := chi.URLParam(r, name)
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < 1 {
		return 0, errors.New("invalid id")
	}
	return id, nil
}
