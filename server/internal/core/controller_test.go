package core

import (
	"strings"
	"testing"
	"time"
)

func TestProjectContainsContainerID(t *testing.T) {
	project := Project{Containers: []Container{{ID: "3ba234e856f1"}}}
	if !projectContainsContainerID(project, "3ba234e856f1aabbcc") {
		t.Fatal("expected full hostname ID to match discovered short container ID")
	}
	if projectContainsContainerID(project, "docker02") {
		t.Fatal("host names must not be mistaken for container IDs")
	}
}

func TestIsControllerProjectNameFallback(t *testing.T) {
	t.Setenv("STACK_MANAGER_PROJECT_NAME", "")
	engine := NewEngine("/docker", "")
	if !engine.IsControllerProject(&Project{Name: "stack-manager"}) {
		t.Fatal("expected conventional Stack Manager project name to be protected")
	}
	if engine.IsControllerProject(&Project{Name: "webtop"}) {
		t.Fatal("unrelated project must not be protected")
	}
}

func TestIsControllerProjectConfiguredName(t *testing.T) {
	t.Setenv("STACK_MANAGER_PROJECT_NAME", "controller-renamed")
	engine := NewEngine("/docker", "")
	if !engine.IsControllerProject(&Project{Name: "controller-renamed"}) {
		t.Fatal("expected configured controller name to be protected")
	}
	if !engine.IsControllerProject(&Project{Name: "stack-manager"}) {
		t.Fatal("conventional controller name must remain protected as a fail-safe")
	}
}

func TestControllerPullIsRejectedInsideEngine(t *testing.T) {
	t.Setenv("STACK_MANAGER_PROJECT_NAME", "")
	engine := NewEngine("/docker", "")
	result := engine.Pull(&Project{Name: "stack-manager"}, 0)
	if result.Success || result.ExitCode != -1 || result.Output != ControllerImageActionMessage+"\n" {
		t.Fatalf("unexpected protected pull result: %#v", result)
	}
}

func TestComposePullIgnoresBuildableServices(t *testing.T) {
	args := composePullArgs(&Project{ImageSources: []ImageSource{
		{Service: "init", Image: "busybox:1", Build: false},
		{Service: "app", Image: "app:local", Build: true},
	}})
	if got, want := strings.Join(args, " "), "pull --ignore-buildable"; got != want {
		t.Fatalf("unexpected mixed-project pull args: got %q want %q", got, want)
	}
}

func TestComposePullKeepsNormalPullForRegistryOnlyProjects(t *testing.T) {
	args := composePullArgs(&Project{ImageSources: []ImageSource{{Service: "app", Image: "nginx:latest"}}})
	if got, want := strings.Join(args, " "), "pull"; got != want {
		t.Fatalf("unexpected registry-only pull args: got %q want %q", got, want)
	}
}

func TestControllerLifecycleActionsAreRefused(t *testing.T) {
	t.Setenv("STACK_MANAGER_PROJECT_NAME", "")
	engine := NewEngine("/docker", "")
	called := false
	engine.dockerExec = func(args ...string) (*ExecResult, error) { called = true; return &ExecResult{}, nil }
	engine.dockerExecWithTimeout = func(_ time.Duration, args ...string) (*ExecResult, error) {
		called = true
		return &ExecResult{}, nil
	}
	project := &Project{Name: "stack-manager", Dir: "/docker/stack-manager"}
	for name, run := range map[string]func(*Project) *OpResult{"up": engine.Up, "down": engine.Down, "restart": engine.Restart} {
		result := run(project)
		if result.Success || !strings.Contains(result.Output, "Settings > Update") {
			t.Fatalf("%s on the controller should be refused, got %+v", name, result)
		}
	}
	if called {
		t.Fatal("no docker command may run for a refused controller action")
	}
	jobs := NewJobManager(nil)
	for _, action := range []string{"up", "down", "restart", "pull", "update"} {
		if _, err := jobs.Start(engine, project, action, 0); err == nil {
			t.Fatalf("job %s on the controller should be refused", action)
		}
	}
	if _, blocked := ControllerBlockedAction("status"); blocked {
		t.Fatal("status must stay available for the controller")
	}
}
