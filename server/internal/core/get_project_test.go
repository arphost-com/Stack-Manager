package core

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newLookupTestEngine(t *testing.T) (*Engine, string) {
	t.Helper()
	root := t.TempDir()
	for _, name := range []string{"alpha", "beta", ".hidden"} {
		dir := filepath.Join(root, name)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "docker-compose.yml"), []byte("services: {}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(root, "notaproject"), 0o755); err != nil {
		t.Fatal(err)
	}
	e := NewEngine(root, "")
	e.dockerExec = func(args ...string) (*ExecResult, error) { return &ExecResult{}, nil }
	e.dockerExecWithTimeout = func(_ time.Duration, args ...string) (*ExecResult, error) { return &ExecResult{}, nil }
	return e, root
}

func TestGetProjectFindsOnlyTheNamedProject(t *testing.T) {
	e, root := newLookupTestEngine(t)
	p, err := e.GetProject("beta")
	if err != nil {
		t.Fatalf("GetProject: %v", err)
	}
	if p.Name != "beta" || p.Dir != filepath.Join(root, "beta") {
		t.Fatalf("got %+v", p)
	}
	all, err := e.DiscoverProjects()
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range all {
		if d.Name == "beta" && d.Dir != p.Dir {
			t.Fatalf("GetProject dir %q differs from discovery %q", p.Dir, d.Dir)
		}
	}
}

func TestGetProjectRejectsNamesDiscoveryNeverReturns(t *testing.T) {
	e, _ := newLookupTestEngine(t)
	for _, name := range []string{"", ".hidden", "..", "../alpha", "alpha/../beta", `a\b`, "notaproject", "missing"} {
		if _, err := e.GetProject(name); err == nil {
			t.Fatalf("GetProject(%q) should fail", name)
		} else if _, ok := err.(*ErrNotFound); !ok {
			t.Fatalf("GetProject(%q) error %T, want *ErrNotFound", name, err)
		}
	}
}

func TestGetProjectMissingRootIsNotErrNotFound(t *testing.T) {
	root := filepath.Join(t.TempDir(), "gone")
	e := NewEngine(root, "")
	_, err := e.GetProject("alpha")
	if err == nil {
		t.Fatal("GetProject with a missing root should fail")
	}
	var notFound *ErrNotFound
	if errors.As(err, &notFound) {
		t.Fatalf("missing root returned ErrNotFound (%v); the scheduler would disable the schedule", err)
	}
	if !strings.Contains(err.Error(), "root directory does not exist") {
		t.Fatalf("error should name the missing root: %v", err)
	}
}
