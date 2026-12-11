package core

import (
	"os"
	"regexp"
	"testing"
)

// Builds from a GitHub context (ARPVPN, ProxyForge) routinely take longer than
// five minutes. A hardcoded 300 second deadline on up, down, restart or an
// update hook made "Spin it Up" fail with "timed out after 5m0s" even though
// the page said 0 = no timeout. Only the read-only ps status call may keep a
// fixed deadline.
func TestLongComposeActionsUseTheCallerTimeout(t *testing.T) {
	src, err := os.ReadFile("jobs.go")
	if err != nil {
		t.Fatal(err)
	}
	hardcoded := regexp.MustCompile(`run(Compose|Command)Job\([^)]*\b300\b[^)]*\)`)
	for _, match := range hardcoded.FindAll(src, -1) {
		if regexp.MustCompile(`"ps"`).Match(match) {
			continue
		}
		t.Errorf("jobs.go hardcodes a 300 second timeout: %s", match)
	}
}

func TestZeroTimeoutHasNoDeadline(t *testing.T) {
	ctx, cancel := commandJobContext(0)
	defer cancel()
	if _, ok := ctx.Deadline(); ok {
		t.Fatal("timeout 0 must mean no deadline")
	}
}
