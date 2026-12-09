package core

import (
	"strings"
	"testing"
)

func TestCommandFailureReasonFindsTheCause(t *testing.T) {
	out := "=== docker compose pull ===\n" +
		" 9fbe9df73072 Downloading [============>       ]  831.9MB/3.322GB\n" +
		" b7c68a8512d7 Extracting 10 s\n" +
		"failed to prepare extraction snapshot \"extract-1\": failed to create temp dir: mkdir /var/lib/containerd/x: no space left on device\n"
	got := commandFailureReason(out)
	if got == "" || !strings.Contains(got, "no space left on device") {
		t.Fatalf("got %q", got)
	}
}

func TestCommandFailureReasonSkipsProgressLines(t *testing.T) {
	out := " app Pulling\n" + "some plain explanation line\n" + " 4e074f57f0b4 Pull complete\n"
	if got := commandFailureReason(out); got != "some plain explanation line" {
		t.Fatalf("got %q", got)
	}
	if got := commandFailureReason(""); got != "" {
		t.Fatalf("empty output should give no reason, got %q", got)
	}
}
