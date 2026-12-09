package core

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const templateProvenanceFile = ".stack-manager-template.json"

type templateProvenance struct {
	TemplateID     string `json:"template_id"`
	TemplateSHA256 string `json:"template_sha256"`
	ComposeSHA256  string `json:"compose_sha256"`
}

// TemplateUpdatePreview reports whether a running project can be updated from
// its matching catalog template, and what would change.
type TemplateUpdatePreview struct {
	HasTemplate             bool     `json:"has_template"`
	TemplateID              string   `json:"template_id,omitempty"`
	TemplateName            string   `json:"template_name,omitempty"`
	ComposeChanged          bool     `json:"compose_changed"`
	PersistentMountsChanged bool     `json:"persistent_mounts_changed"`
	NewEnvKeys              []string `json:"new_env_keys,omitempty"`
	GPUApplied              bool     `json:"gpu_applied"`
}

func composeSHA256(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

func writeTemplateProvenance(projectDir, templateID string) error {
	tmpl, ok := GetBuiltinStackTemplate(templateID)
	if !ok {
		return fmt.Errorf("catalog template %q is not available", templateID)
	}
	composePath := composeFileForDir(projectDir)
	if composePath == "" {
		return fmt.Errorf("cannot record template provenance without a compose file")
	}
	content, err := os.ReadFile(composePath)
	if err != nil {
		return fmt.Errorf("read compose for template provenance: %w", err)
	}
	payload, err := encodeTemplateProvenance(templateID, tmpl.ComposeContent, content)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(projectDir, templateProvenanceFile), payload, 0640); err != nil {
		return fmt.Errorf("write template provenance: %w", err)
	}
	return nil
}

func encodeTemplateProvenance(templateID, templateCompose string, installedCompose []byte) ([]byte, error) {
	payload, err := json.MarshalIndent(templateProvenance{
		TemplateID:     templateID,
		TemplateSHA256: composeSHA256([]byte(templateCompose)),
		ComposeSHA256:  composeSHA256(installedCompose),
	}, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode template provenance: %w", err)
	}
	return append(payload, '\n'), nil
}

func templateForManagedProject(project *Project) (StackTemplate, templateProvenance, error) {
	var provenance templateProvenance
	payload, err := os.ReadFile(filepath.Join(project.Dir, templateProvenanceFile))
	if err != nil {
		if os.IsNotExist(err) {
			return StackTemplate{}, provenance, fmt.Errorf("project is not explicitly managed by a catalog template")
		}
		return StackTemplate{}, provenance, fmt.Errorf("read template provenance: %w", err)
	}
	if err := json.Unmarshal(payload, &provenance); err != nil || provenance.TemplateID == "" || provenance.TemplateSHA256 == "" || provenance.ComposeSHA256 == "" {
		return StackTemplate{}, provenance, fmt.Errorf("template provenance is invalid")
	}
	if provenance.ComposeSHA256 != provenance.TemplateSHA256 {
		return StackTemplate{}, provenance, fmt.Errorf("project compose was customized before catalog deployment")
	}
	tmpl, ok := GetBuiltinStackTemplate(provenance.TemplateID)
	if !ok {
		return StackTemplate{}, provenance, fmt.Errorf("catalog template %q is no longer available", provenance.TemplateID)
	}
	current, err := os.ReadFile(project.ComposeFile)
	if err != nil {
		return StackTemplate{}, provenance, fmt.Errorf("read current compose: %w", err)
	}
	if composeSHA256(current) != provenance.ComposeSHA256 {
		return StackTemplate{}, provenance, fmt.Errorf("project compose has local changes after catalog deployment")
	}
	return tmpl, provenance, nil
}

func normalizeComposeText(s string) string {
	// Compare ignoring trailing whitespace and blank-line noise so that a mere
	// reformat doesn't read as a change.
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	for _, l := range lines {
		out = append(out, strings.TrimRight(l, " \t\r"))
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

// composeServiceMounts extracts short-syntax service mounts from conventional
// Compose YAML. If either file uses a layout this small parser cannot prove
// equivalent, persistentMountsChanged fails closed and requires manual review.
func composeServiceMounts(compose string) (map[string][]string, bool, bool) {
	services := map[string][]string{}
	inServices, inVolumes, seenVolumes := false, false, false
	known := true
	currentService := ""
	for _, raw := range strings.Split(compose, "\n") {
		line := strings.TrimRight(raw, " \t\r")
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		indent := len(line) - len(strings.TrimLeft(line, " "))
		if indent == 0 {
			inServices = trimmed == "services:"
			currentService, inVolumes = "", false
			continue
		}
		if !inServices {
			continue
		}
		if indent == 2 && strings.HasSuffix(trimmed, ":") {
			currentService = strings.TrimSuffix(trimmed, ":")
			services[currentService] = nil
			inVolumes = false
			continue
		}
		if currentService == "" {
			continue
		}
		if indent == 4 && trimmed == "volumes:" {
			inVolumes, seenVolumes = true, true
			continue
		}
		if indent == 4 && strings.HasPrefix(trimmed, "volumes:") {
			// Inline and long syntax need a full YAML parser. Refuse an
			// automatic rewrite rather than guessing that storage is unchanged.
			known = false
		}
		if indent <= 4 {
			inVolumes = false
		}
		if inVolumes && indent >= 6 && strings.HasPrefix(trimmed, "- ") {
			mount := strings.TrimSpace(strings.TrimPrefix(trimmed, "- "))
			if strings.HasPrefix(mount, "type:") {
				known = false
			}
			services[currentService] = append(services[currentService], mount)
		}
	}
	return services, seenVolumes, known
}

func persistentMountsChanged(current, replacement string) bool {
	currentMounts, currentHasMounts, currentKnown := composeServiceMounts(current)
	replacementMounts, replacementHasMounts, replacementKnown := composeServiceMounts(replacement)
	if !currentKnown || !replacementKnown || currentHasMounts != replacementHasMounts || len(currentMounts) != len(replacementMounts) {
		return true
	}
	for service, mounts := range currentMounts {
		candidate, ok := replacementMounts[service]
		if !ok || len(mounts) != len(candidate) {
			return true
		}
		for i := range mounts {
			if mounts[i] != candidate[i] {
				return true
			}
		}
	}
	return false
}

// envKey returns the KEY of a "KEY=value" line, or "" for comments/blank lines.
func envKey(line string) string {
	t := strings.TrimSpace(line)
	if t == "" || strings.HasPrefix(t, "#") {
		return ""
	}
	if i := strings.IndexByte(t, '='); i > 0 {
		return strings.TrimSpace(t[:i])
	}
	return ""
}

func parseEnvMap(s string) map[string]string {
	m := map[string]string{}
	for _, line := range strings.Split(s, "\n") {
		k := envKey(line)
		if k == "" {
			continue
		}
		t := strings.TrimSpace(line)
		m[k] = t[strings.IndexByte(t, '=')+1:]
	}
	return m
}

// newEnvKeys lists keys present in the template's env but not in the project's
// current .env — the settings a template update would introduce.
func newEnvKeys(existing, template string) []string {
	have := readEnvContentKeys(existing)
	var keys []string
	seen := map[string]bool{}
	for _, line := range strings.Split(template, "\n") {
		k := envKey(line)
		if k == "" || seen[k] {
			continue
		}
		seen[k] = true
		if _, ok := have[k]; !ok {
			keys = append(keys, k)
		}
	}
	return keys
}

// Preserve the entire operator file, including quoting, comments, and settings
// the new template does not use. Append only assignments for new catalog keys.
func mergeEnvKeepingValues(existing, template string) string {
	if existing == "" {
		return template
	}
	have := readEnvContentKeys(existing)
	var additions []string
	for _, line := range strings.Split(template, "\n") {
		key := envKey(line)
		if key == "" {
			continue
		}
		if _, ok := have[key]; ok {
			continue
		}
		have[key] = struct{}{}
		additions = append(additions, line)
	}
	if len(additions) == 0 {
		return existing
	}
	return existing + "\n# Added by the catalog template update\n" + strings.Join(additions, "\n") + "\n"
}

// PreviewTemplateUpdate reports whether an explicitly template-managed,
// unmodified project differs from its recorded catalog template.
func (e *Engine) PreviewTemplateUpdate(project *Project) *TemplateUpdatePreview {
	tmpl, _, err := templateForManagedProject(project)
	if err != nil {
		return &TemplateUpdatePreview{HasTemplate: false}
	}
	curCompose, _ := os.ReadFile(project.ComposeFile)
	curEnv, _ := os.ReadFile(filepath.Join(project.Dir, ".env"))
	return &TemplateUpdatePreview{
		HasTemplate:             true,
		TemplateID:              tmpl.ID,
		TemplateName:            tmpl.Name,
		ComposeChanged:          normalizeComposeText(string(curCompose)) != normalizeComposeText(tmpl.ComposeContent),
		PersistentMountsChanged: persistentMountsChanged(string(curCompose), tmpl.ComposeContent),
		NewEnvKeys:              newEnvKeys(string(curEnv), tmpl.EnvContent),
		GPUApplied:              composeHasGPU(string(curCompose)),
	}
}

// composeHasGPU is a light check so the UI can warn that re-applying the
// template overwrites a project's GPU passthrough (it lives in the compose).
func composeHasGPU(compose string) bool {
	c := strings.ToLower(compose)
	return strings.Contains(c, "driver: nvidia") || strings.Contains(c, "[gpu]") || strings.Contains(c, "- gpu")
}

// ApplyTemplateUpdate updates the catalog-managed files while preserving
// operator environment settings. Changed files are backed up before writes.
func (e *Engine) ApplyTemplateUpdate(project *Project) (*TemplateUpdatePreview, error) {
	tmpl, _, err := templateForManagedProject(project)
	if err != nil {
		return nil, fmt.Errorf("catalog template update unavailable: %w", err)
	}
	curCompose, err := os.ReadFile(project.ComposeFile)
	if err != nil {
		return nil, fmt.Errorf("read compose: %w", err)
	}
	if persistentMountsChanged(string(curCompose), tmpl.ComposeContent) {
		return nil, fmt.Errorf("refusing catalog template apply: it changes service mount topology; review and migrate compose.yml manually")
	}
	envPath := filepath.Join(project.Dir, ".env")
	curEnv, err := os.ReadFile(envPath)
	envExists := err == nil
	if err != nil && !os.IsNotExist(err) {
		return nil, fmt.Errorf("read .env: %w", err)
	}
	merged := mergeEnvKeepingValues(string(curEnv), tmpl.EnvContent)
	composeChanged := string(curCompose) != tmpl.ComposeContent
	envChanged := string(curEnv) != merged
	ts := time.Now().UTC().Format(templateBackupTimestamp)
	if composeChanged {
		if err := backUpTemplateFile(project.ComposeFile, ts, curCompose, 0640); err != nil {
			return nil, fmt.Errorf("back up compose: %w", err)
		}
	}
	if envChanged && envExists {
		if err := backUpTemplateFile(envPath, ts, curEnv, 0600); err != nil {
			return nil, fmt.Errorf("back up .env: %w", err)
		}
	}
	var changes []catalogFileChange
	if composeChanged {
		changes = append(changes, catalogFileChange{project.ComposeFile, curCompose, []byte(tmpl.ComposeContent), 0640, true})
	}
	if envChanged {
		changes = append(changes, catalogFileChange{envPath, curEnv, []byte(merged), 0600, envExists})
	}
	if composeChanged {
		provenancePath := filepath.Join(project.Dir, templateProvenanceFile)
		original, err := os.ReadFile(provenancePath)
		if err != nil {
			return nil, fmt.Errorf("read template provenance: %w", err)
		}
		replacement, err := encodeTemplateProvenance(tmpl.ID, tmpl.ComposeContent, []byte(tmpl.ComposeContent))
		if err != nil {
			return nil, err
		}
		changes = append(changes, catalogFileChange{provenancePath, original, replacement, 0640, true})
	}
	if err := writeCatalogChanges(changes); err != nil {
		return nil, err
	}
	return &TemplateUpdatePreview{
		HasTemplate:    true,
		TemplateID:     tmpl.ID,
		TemplateName:   tmpl.Name,
		ComposeChanged: composeChanged,
		NewEnvKeys:     newEnvKeys(string(curEnv), tmpl.EnvContent),
		GPUApplied:     composeHasGPU(string(curCompose)),
	}, nil
}

type catalogFileChange struct {
	path     string
	old, new []byte
	mode     os.FileMode
	existed  bool
}

// Keep existing file ownership and permissions. Restore the attempted files in
// reverse order if an in-place write fails, retaining the timestamped backups.
func writeCatalogChanges(changes []catalogFileChange) error {
	for i, change := range changes {
		if err := os.WriteFile(change.path, change.new, change.mode); err != nil {
			result := fmt.Errorf("write catalog file %s: %w", filepath.Base(change.path), err)
			for j := i; j >= 0; j-- {
				attempted := changes[j]
				var restoreErr error
				if attempted.existed {
					restoreErr = os.WriteFile(attempted.path, attempted.old, attempted.mode)
				} else {
					restoreErr = os.Remove(attempted.path)
					if os.IsNotExist(restoreErr) {
						restoreErr = nil
					}
				}
				if restoreErr != nil {
					result = errors.Join(result, fmt.Errorf("restore %s: %w", filepath.Base(attempted.path), restoreErr))
				}
			}
			return result
		}
	}
	return nil
}

const (
	templateBackupTimestamp = "20060102-150405.000000000"
	templateBackupsToKeep   = 3
)

func backUpTemplateFile(path, timestamp string, content []byte, mode os.FileMode) error {
	backup := path + ".bak-" + timestamp
	file, err := os.OpenFile(backup, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	_, writeErr := file.Write(content)
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return errors.Join(err, os.Remove(backup))
	}
	return nil
}

// pruneTemplateBackups touches only regular files in this project's catalog
// backup naming scheme. Keep older second-resolution backups eligible, too.
func pruneTemplateBackups(path string) (int, error) {
	dir := filepath.Dir(path)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, err
	}
	prefix := filepath.Base(path) + ".bak-"
	var backups []string
	for _, entry := range entries {
		stamp, match := strings.CutPrefix(entry.Name(), prefix)
		if !match || !entry.Type().IsRegular() {
			continue
		}
		created, err := time.Parse(templateBackupTimestamp, stamp)
		if err == nil && created.Format(templateBackupTimestamp) == stamp {
			backups = append(backups, entry.Name())
			continue
		}
		const previousFormat = "20060102-150405"
		created, err = time.Parse(previousFormat, stamp)
		if err == nil && created.Format(previousFormat) == stamp {
			backups = append(backups, entry.Name())
		}
	}
	var removeErr error
	var removed int
	for _, name := range backups[:max(0, len(backups)-templateBackupsToKeep)] {
		if err := os.Remove(filepath.Join(dir, name)); err != nil && !os.IsNotExist(err) {
			removeErr = errors.Join(removeErr, err)
		} else if err == nil {
			removed++
		}
	}
	return removed, removeErr
}

// RecreateFromTemplate serializes catalog upgrades through recreation and backup
// retention. Failed recreations keep every restore point.
func (e *Engine) RecreateFromTemplate(project *Project) (*TemplateUpdatePreview, *OpResult, error) {
	e.templateUpdateMu.Lock()
	defer e.templateUpdateMu.Unlock()
	applied, err := e.ApplyTemplateUpdate(project)
	if err != nil {
		return nil, nil, err
	}
	result := e.ExecCompose(project, "up", "-d", "--force-recreate")
	if !result.Success {
		return applied, result, nil
	}
	composeRemoved, composeErr := pruneTemplateBackups(project.ComposeFile)
	envRemoved, envErr := pruneTemplateBackups(filepath.Join(project.Dir, ".env"))
	if removed := composeRemoved + envRemoved; removed > 0 {
		result.Output += fmt.Sprintf("\nRemoved %d older catalog backup files. Kept the newest %d per file.\n", removed, templateBackupsToKeep)
	}
	if errors.Join(composeErr, envErr) != nil {
		result.Output += "\nWARNING: catalog backup cleanup was incomplete. Check project directory permissions.\n"
	}
	return applied, result, nil
}
