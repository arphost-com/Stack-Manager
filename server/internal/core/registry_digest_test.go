package core

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testIndexDigest = "sha256:66c798d79a95c2691f280329c3611dba1746117c61c9f331907ca35a06a52778"

func newFakeRegistry(t *testing.T, manifestStatus int) (*httptest.Server, *int) {
	t.Helper()
	tokenCalls := 0
	var srv *httptest.Server
	srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/token":
			tokenCalls++
			if r.URL.Query().Get("scope") != "repository:pihole/pihole:pull" {
				t.Errorf("token scope = %q", r.URL.Query().Get("scope"))
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"token":"abc"}`))
		case strings.HasPrefix(r.URL.Path, "/v2/pihole/pihole/manifests/latest"):
			if r.Method != http.MethodHead {
				t.Errorf("manifest method = %s, want HEAD", r.Method)
			}
			if !strings.Contains(r.Header.Get("Accept"), "image.index") {
				t.Errorf("Accept header lacks the index type: %q", r.Header.Get("Accept"))
			}
			if r.Header.Get("Authorization") != "Bearer abc" {
				w.Header().Set("Www-Authenticate", `Bearer realm="`+srv.URL+`/token",service="registry.test",scope="repository:pihole/pihole:pull"`)
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if manifestStatus == http.StatusOK {
				w.Header().Set("Docker-Content-Digest", testIndexDigest)
			}
			w.WriteHeader(manifestStatus)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &tokenCalls
}

func TestRegistryManifestDigestUsesIndexDigestAfterBearerChallenge(t *testing.T) {
	srv, tokenCalls := newFakeRegistry(t, http.StatusOK)
	host := strings.TrimPrefix(srv.URL, "https://")
	c := &registryDigestClient{http: srv.Client()}
	got, err := c.ManifestDigest(context.Background(), host+"/pihole/pihole:latest")
	if err != nil {
		t.Fatalf("ManifestDigest: %v", err)
	}
	if got != testIndexDigest || *tokenCalls != 1 {
		t.Fatalf("digest=%q tokenCalls=%d", got, *tokenCalls)
	}
	// The local RepoDigest holds the same index digest, so this is current.
	if !digestMatches("pihole/pihole@"+testIndexDigest, got) {
		t.Fatal("index digest should match the local repo digest")
	}
}

func TestRegistryManifestDigestRateLimitStopsFleetScan(t *testing.T) {
	srv, _ := newFakeRegistry(t, http.StatusTooManyRequests)
	host := strings.TrimPrefix(srv.URL, "https://")
	c := &registryDigestClient{http: srv.Client()}
	_, err := c.ManifestDigest(context.Background(), host+"/pihole/pihole:latest")
	if err == nil || !IsRegistryRateLimitError(err.Error()) {
		t.Fatalf("want a rate limit error, got %v", err)
	}
	if errors.Is(err, errRegistryDigestUnsupported) {
		t.Fatal("a rate limit must not fall back to the CLI and query again")
	}
}

func TestRegistryManifestDigestPinnedReference(t *testing.T) {
	c := &registryDigestClient{http: http.DefaultClient}
	got, err := c.ManifestDigest(context.Background(), "redis@"+testIndexDigest)
	if err != nil || got != testIndexDigest {
		t.Fatalf("got %q, %v", got, err)
	}
}

func TestRegistryManifestDigestUnreachableFallsBack(t *testing.T) {
	c := &registryDigestClient{http: http.DefaultClient}
	_, err := c.ManifestDigest(context.Background(), "127.0.0.1:1/x/y:latest")
	if !errors.Is(err, errRegistryDigestUnsupported) {
		t.Fatalf("unreachable registry should fall back to the CLI, got %v", err)
	}
}

func TestParseAuthChallenge(t *testing.T) {
	scheme, p := parseAuthChallenge(`Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/redis:pull"`)
	if scheme != "bearer" || p["realm"] != "https://auth.docker.io/token" || p["service"] != "registry.docker.io" || p["scope"] != "repository:library/redis:pull" {
		t.Fatalf("got %q %v", scheme, p)
	}
	if s, _ := parseAuthChallenge(`Basic realm="Registry"`); s != "basic" {
		t.Fatalf("basic scheme = %q", s)
	}
}

func TestManifestIsPlatformList(t *testing.T) {
	if !manifestIsPlatformList([]byte(`[{"Descriptor":{"digest":"sha256:a"}},{"Descriptor":{"digest":"sha256:b"}}]`)) {
		t.Fatal("two platform entries should be a list")
	}
	if manifestIsPlatformList([]byte(`{"Descriptor":{"digest":"sha256:a"}}`)) {
		t.Fatal("a single manifest is not a list")
	}
}
