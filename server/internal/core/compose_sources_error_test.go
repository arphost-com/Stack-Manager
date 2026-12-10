package core

import (
	"errors"
	"strings"
	"testing"
)

func TestComposeSourcesErrorKeepsTheCause(t *testing.T) {
	err := errors.New("compose config failed: exit status 15: error while interpolating services.gateway.ports.[]: required variable LOCKER_INTERNAL_IP is missing a value: Set the approved internal IPv4 address\nerror while interpolating more")
	got := composeSourcesError(err)
	if !strings.HasPrefix(got, "error while interpolating services.gateway.ports") || !strings.Contains(got, "LOCKER_INTERNAL_IP") || strings.Contains(got, "\n") {
		t.Fatalf("got %q", got)
	}
	long := composeSourcesError(errors.New(strings.Repeat("x", 500)))
	if len(long) > 310 {
		t.Fatalf("message not trimmed: %d", len(long))
	}
}
