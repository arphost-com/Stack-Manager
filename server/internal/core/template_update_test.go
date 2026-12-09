package core

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTestTemplateProvenance(t *testing.T, dir, templateID string, compose []byte) {
	t.Helper()
	hash := composeSHA256(compose)
	payload, err := json.Marshal(templateProvenance{TemplateID: templateID, TemplateSHA256: hash, ComposeSHA256: hash})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, templateProvenanceFile), payload, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestPersistentMountsChangedRejectsBindToNamedVolume(t *testing.T) {
	current := "services:\n  uptime-kuma:\n    volumes:\n      - ./uptime-kuma:/app/data\n"
	replacement := "services:\n  uptime-kuma:\n    volumes:\n      - uptime-kuma-data:/app/data\n"
	if !persistentMountsChanged(current, replacement) {
		t.Fatal("bind mount replaced by a named volume must require manual migration")
	}
}

func TestApplyTemplateUpdateRefusesPersistentMountMigration(t *testing.T) {
	dir := t.TempDir()
	compose := "services:\n  uptime-kuma:\n    image: louislam/uptime-kuma:1\n    volumes:\n      - ./uptime-kuma:/app/data\n"
	path := filepath.Join(dir, "compose.yml")
	if err := os.WriteFile(path, []byte(compose), 0600); err != nil {
		t.Fatal(err)
	}
	writeTestTemplateProvenance(t, dir, "uptime-kuma", []byte(compose))
	_, err := (&Engine{}).ApplyTemplateUpdate(&Project{Name: "uptime-kuma", Dir: dir, ComposeFile: path})
	if err == nil || !strings.Contains(err.Error(), "mount topology") {
		t.Fatalf("expected persistent-mount guard error, got %v", err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != compose {
		t.Fatalf("compose changed despite rejected template apply: %q, %v", string(got), err)
	}
}

func TestPreviewTemplateUpdateDoesNotInferProvenanceFromProjectName(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "compose.yml")
	tmpl, _ := GetBuiltinStackTemplate("docmost")
	if err := os.WriteFile(path, []byte(tmpl.ComposeContent), 0600); err != nil {
		t.Fatal(err)
	}
	preview := (&Engine{}).PreviewTemplateUpdate(&Project{Name: "docmost", Dir: dir, ComposeFile: path})
	if preview.HasTemplate {
		t.Fatal("a project name matching the catalog must not authorize template replacement")
	}
}

func TestPreviewTemplateUpdateRequiresUnmodifiedManagedCompose(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "compose.yml")
	tmpl, _ := GetBuiltinStackTemplate("docmost")
	if err := os.WriteFile(path, []byte(tmpl.ComposeContent), 0600); err != nil {
		t.Fatal(err)
	}
	if err := writeTemplateProvenance(dir, "docmost"); err != nil {
		t.Fatal(err)
	}
	project := &Project{Name: "renamed-docmost", Dir: dir, ComposeFile: path}
	if preview := (&Engine{}).PreviewTemplateUpdate(project); !preview.HasTemplate {
		t.Fatal("explicitly managed project should resolve its recorded template")
	}
	if err := os.WriteFile(path, []byte("services:\n  app:\n    image: docmost/docmost:custom\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if preview := (&Engine{}).PreviewTemplateUpdate(project); preview.HasTemplate {
		t.Fatal("locally modified compose must not be offered automatic template replacement")
	}
}

func TestGenericOverwriteClearsTemplateProvenance(t *testing.T) {
	root := t.TempDir()
	engine := &Engine{RootDir: root}
	tmpl, _ := GetBuiltinStackTemplate("docmost")
	compose := tmpl.ComposeContent
	project, err := engine.CreateProject(CreateProjectRequest{
		Name: "docmost-custom", TemplateID: "docmost", ComposeContent: compose,
	})
	if err != nil {
		t.Fatal(err)
	}
	if preview := engine.PreviewTemplateUpdate(project); !preview.HasTemplate {
		t.Fatal("catalog-created project should have explicit template provenance")
	}
	project, err = engine.CreateProject(CreateProjectRequest{
		Name: "docmost-custom", ComposeContent: compose, Overwrite: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if preview := engine.PreviewTemplateUpdate(project); preview.HasTemplate {
		t.Fatal("generic overwrite must clear template provenance")
	}
}

func TestCustomizedCatalogComposeIsNotEligibleForReplacement(t *testing.T) {
	root := t.TempDir()
	engine := &Engine{RootDir: root}
	project, err := engine.CreateProject(CreateProjectRequest{
		Name: "custom-docmost", TemplateID: "docmost",
		ComposeContent: "services:\n  docmost:\n    image: docmost/docmost:custom\n",
	})
	if err != nil {
		t.Fatal(err)
	}
	if preview := engine.PreviewTemplateUpdate(project); preview.HasTemplate {
		t.Fatal("a Compose file customized in the catalog editor must not be eligible for replacement")
	}
}

func TestMergeEnvKeepingValues_Emulatorjs(t *testing.T) {
	// A project deployed from the OLD emulatorjs template being updated to the
	// NEW one: the frontend key is added, the user's management port is kept,
	// and the now-unused key is preserved (not lost).
	existing := "EMULATORJS_PORT=3000\nEMULATORJS_MGMT_PORT=3001\nPUID=1000\nPGID=1000\nTZ=Etc/UTC\n"
	template := "EMULATORJS_FRONTEND_PORT=8082\nEMULATORJS_MGMT_PORT=3000\nPUID=1000\nPGID=1000\nTZ=Etc/UTC\n"

	merged := mergeEnvKeepingValues(existing, template)
	m := parseEnvMap(merged)

	if m["EMULATORJS_FRONTEND_PORT"] != "8082" {
		t.Errorf("new template key not added: got %q", m["EMULATORJS_FRONTEND_PORT"])
	}
	if m["EMULATORJS_MGMT_PORT"] != "3001" {
		t.Errorf("existing value not preserved for EMULATORJS_MGMT_PORT: got %q, want 3001", m["EMULATORJS_MGMT_PORT"])
	}
	if m["EMULATORJS_PORT"] != "3000" {
		t.Errorf("dropped key not preserved: EMULATORJS_PORT got %q, want 3000", m["EMULATORJS_PORT"])
	}
	if m["PUID"] != "1000" || m["TZ"] != "Etc/UTC" {
		t.Errorf("common keys mangled: PUID=%q TZ=%q", m["PUID"], m["TZ"])
	}
}

func TestMergeEnvKeepingValues_PreservesSecrets(t *testing.T) {
	// A generated secret in the project's .env must survive a template update
	// even though the template ships a change-me placeholder.
	existing := "JWT_SECRET=abc123realsecret\nDB_PASSWORD=hunter2\n"
	template := "JWT_SECRET=change-me\nDB_PASSWORD=change-me\nNEW_FLAG=on\n"
	m := parseEnvMap(mergeEnvKeepingValues(existing, template))
	if m["JWT_SECRET"] != "abc123realsecret" || m["DB_PASSWORD"] != "hunter2" {
		t.Errorf("secrets clobbered by template placeholders: %v", m)
	}
	if m["NEW_FLAG"] != "on" {
		t.Errorf("new template key not added: %q", m["NEW_FLAG"])
	}
}

func TestNewEnvKeys(t *testing.T) {
	got := newEnvKeys("A=1\nB=2\n", "A=x\nB=y\nC=z\n")
	if len(got) != 1 || got[0] != "C" {
		t.Errorf("newEnvKeys = %v, want [C]", got)
	}
}

func TestCatalogRecreationRetainsLatestBackups(t *testing.T) {
	for _, failure := range []string{"", "up"} {
		t.Run("recreate-"+failure, func(t *testing.T) {
			engine, project, trace := cleanupFixture(t, failure)
			template, ok := GetBuiltinStackTemplate("nginx-static")
			if !ok {
				t.Fatal("missing template")
			}
			oldCompose := strings.Replace(template.ComposeContent, "nginx:stable-alpine", "nginx:old", 1)
			if oldCompose == template.ComposeContent {
				t.Fatal("fixture did not change the image")
			}
			if err := os.WriteFile(project.ComposeFile, []byte(oldCompose), 0600); err != nil {
				t.Fatal(err)
			}
			writeTestTemplateProvenance(t, project.Dir, template.ID, []byte(oldCompose))

			envPath := filepath.Join(project.Dir, ".env")
			env := "# Keep operator comments\nexport WEB_PORT=9080\nCUSTOM_OPTION='two words'\n"
			if err := os.WriteFile(envPath, []byte(env), 0600); err != nil {
				t.Fatal(err)
			}
			stamps := []string{"20200101-000000", "20200102-000000", "20200103-000000.000000001", "20200104-000000"}
			for _, stamp := range stamps {
				for _, path := range []string{project.ComposeFile, envPath} {
					if err := os.WriteFile(path+".bak-"+stamp, []byte("fixture"), 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			unrelated := []string{
				project.ComposeFile + ".bak-manual",
				filepath.Join(project.Dir, "data.bak-20200101-000000"),
			}
			for _, path := range unrelated {
				if err := os.WriteFile(path, []byte("preserve"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			symlink := project.ComposeFile + ".bak-20190101-000000"
			if err := os.Symlink(unrelated[0], symlink); err != nil {
				t.Fatal(err)
			}

			_, result, err := engine.RecreateFromTemplate(project)
			if err != nil || result == nil || result.Success != (failure == "") {
				t.Fatalf("unexpected recreation outcome: %v, %v", result, err)
			}
			if current, err := os.ReadFile(envPath); err != nil || string(current) != env {
				t.Fatal("recreation changed the existing environment")
			}
			if calls, err := os.ReadFile(trace); err != nil || !strings.Contains(string(calls), "up -d --force-recreate") {
				t.Fatal("catalog recreation was not attempted")
			}

			for _, path := range append(unrelated, symlink) {
				if _, err := os.Lstat(path); err != nil {
					t.Fatalf("unrelated entry was removed: %s", filepath.Base(path))
				}
			}
			for _, path := range []string{project.ComposeFile, envPath} {
				for i, stamp := range stamps {
					_, err := os.Stat(path + ".bak-" + stamp)
					removed := failure == "" && (i == 0 || (i == 1 && path == project.ComposeFile))
					if (removed && !os.IsNotExist(err)) || (!removed && err != nil) {
						t.Fatalf("backup %s has unexpected state: %v", filepath.Base(path)+stamp, err)
					}
				}
			}
			backups, err := filepath.Glob(project.ComposeFile + ".bak-2*.*")
			if err != nil || len(backups) != 2 {
				t.Fatalf("expected one older and one new precise-timestamp backup: %v", backups)
			}
			if original, err := os.ReadFile(backups[1]); err != nil || string(original) != oldCompose {
				t.Fatal("latest backup does not contain the original Compose file")
			}
		})
	}
}

func TestCatalogEnvMergePreservesOriginalBytes(t *testing.T) {
	env := "# Operator settings\nexport PORT=9080\nLOCAL_SETTING='multiple\nlines'\n"
	template := "PORT=3002\nNEW_FLAG=off\n"
	first := mergeEnvKeepingValues(env, template)
	if !strings.HasPrefix(first, env) || !strings.HasSuffix(first, "NEW_FLAG=off\n") || strings.Contains(first, "PORT=3002") {
		t.Fatal("existing environment content changed or new setting was omitted")
	}
	if again := mergeEnvKeepingValues(first, template); again != first {
		t.Fatal("applying the same template again changed the environment")
	}
}

func TestCatalogWriteRestoresFilesAfterPartialFailure(t *testing.T) {
	dir := t.TempDir()
	composePath := filepath.Join(dir, "compose.yml")
	if err := os.WriteFile(composePath, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	badDestination := filepath.Join(dir, "missing", ".env")
	changes := []catalogFileChange{
		{composePath, []byte("original"), []byte("replacement"), 0640, true},
		{badDestination, nil, []byte("NEW_FLAG=on"), 0600, false},
	}
	if err := writeCatalogChanges(changes); err == nil {
		t.Fatal("expected the second catalog file write to fail")
	}
	if restored, err := os.ReadFile(composePath); err != nil || string(restored) != "original" {
		t.Fatal("partial failure did not restore Compose")
	}
	if info, err := os.Stat(composePath); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("partial failure changed existing file permissions")
	}
}
