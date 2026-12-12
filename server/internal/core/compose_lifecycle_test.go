package core

import "testing"

func TestComposeLifecycleCommand(t *testing.T) {
	cases := []struct {
		args []string
		want bool
	}{
		{[]string{"up", "-d"}, true},
		{[]string{"up", "-d", "--force-recreate"}, true},
		{[]string{"down"}, true},
		{[]string{"restart"}, true},
		{[]string{"pull", "--ignore-buildable"}, true},
		{[]string{"ps"}, false},
		{[]string{"logs", "--tail", "100"}, false},
		{nil, false},
	}
	for _, c := range cases {
		if got := composeLifecycleCommand(c.args); got != c.want {
			t.Errorf("composeLifecycleCommand(%v) = %v, want %v", c.args, got, c.want)
		}
	}
}
