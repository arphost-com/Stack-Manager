package handlers

import "testing"

func TestSelfUpdateProgressError(t *testing.T) {
	tests := []struct {
		name           string
		output         string
		runningVersion string
		running        bool
		wantError      bool
	}{
		{name: "running", output: "self-update starting", runningVersion: "1.5.5+old", running: true},
		{name: "verified", output: "self-update starting\nrebuilding at abc1234\nself-update done", runningVersion: "1.5.7+abc1234"},
		{name: "version mismatch", output: "self-update starting\nrebuilding at abc1234\nself-update done", runningVersion: "1.5.5+old", wantError: true},
		{name: "command failure", output: "self-update starting\nERROR: compose up failed", runningVersion: "1.5.5+old", wantError: true},
		{name: "incomplete", output: "self-update starting\nrebuilding at abc1234", runningVersion: "1.5.7+abc1234", wantError: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := selfUpdateProgressError(test.output, test.runningVersion, test.running)
			if (got != "") != test.wantError {
				t.Fatalf("error=%q wantError=%v", got, test.wantError)
			}
		})
	}
}

func TestParseUpdateHistory(t *testing.T) {
	out := "current|20261208T221500Z|ok|abc1234\n" +
		"20261208T221500Z|20261208T221500Z|ok|abc1234\n" +
		"20261201T100000Z|20261201T100000Z|failed|\n" +
		"../etc/passwd|20261201T100000Z|ok|\n" +
		"garbage line\n"
	runs := parseUpdateHistory(out, false)
	if len(runs) != 2 {
		t.Fatalf("got %d runs, want 2 (live copy deduped, bad ids dropped): %+v", len(runs), runs)
	}
	if runs[0].ID != "current" || !runs[0].Current || runs[0].Result != "ok" || runs[0].Commit != "abc1234" {
		t.Fatalf("newest run wrong: %+v", runs[0])
	}
	if runs[1].ID != "20261201T100000Z" || runs[1].Result != "failed" || runs[1].Time != "2026-12-01T10:00:00Z" {
		t.Fatalf("older run wrong: %+v", runs[1])
	}
	running := parseUpdateHistory("current|20261208T221500Z|incomplete|\n", true)
	if len(running) != 1 || !running[0].Running || running[0].Result != "running" {
		t.Fatalf("running run wrong: %+v", running)
	}
}

func TestUpdateRunIDPattern(t *testing.T) {
	for _, ok := range []string{"current", "20261208T221500Z"} {
		if !updateRunIDPattern.MatchString(ok) {
			t.Fatalf("%q should be valid", ok)
		}
	}
	for _, bad := range []string{"", "../x", "20261208T221500Z/../../etc/shadow", "2026120T221500Z", "current.log"} {
		if updateRunIDPattern.MatchString(bad) {
			t.Fatalf("%q should be rejected", bad)
		}
	}
}
