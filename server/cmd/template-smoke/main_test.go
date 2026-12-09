package main

import (
	"testing"

	"github.com/arphost-com/Stack-Manager/server/internal/core"
)

func TestFirecrawlSmokeKeepsOptionalSettingsBlank(t *testing.T) {
	template, ok := core.GetBuiltinStackTemplate("firecrawl")
	if !ok {
		t.Fatal("Firecrawl template not found")
	}

	env := parseEnv(filledEnvContent(template))
	for _, key := range []string{"PROXY_SERVER", "SEARXNG_ENDPOINT", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OLLAMA_BASE_URL", "BLOCK_MEDIA"} {
		value, present := env[key]
		if !present || value != "" {
			t.Errorf("%s must keep its blank template value", key)
		}
	}
	for _, key := range []string{"BULL_AUTH_KEY", "FIRECRAWL_POSTGRES_PASSWORD"} {
		if env[key] == "" {
			t.Errorf("required %s did not receive a test value", key)
		}
	}
}
