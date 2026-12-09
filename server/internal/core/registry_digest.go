package core

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// The registry resolves a tag to one digest: the image index for a
// multi-platform image, or the single manifest otherwise. Docker records that
// same digest in RepoDigests after a pull, so it is the only value a local
// image can be compared with. `docker manifest inspect --verbose` lists the
// per-platform manifests instead, and comparing the first of those with the
// local index digest reported an update for every multi-platform image even
// when a pull changed nothing.
var registryManifestAccept = strings.Join([]string{
	"application/vnd.oci.image.index.v1+json",
	"application/vnd.docker.distribution.manifest.list.v2+json",
	"application/vnd.oci.image.manifest.v1+json",
	"application/vnd.docker.distribution.manifest.v2+json",
}, ", ")

var errRegistryDigestUnsupported = errors.New("registry digest lookup unsupported")

type registryCredentials struct {
	Username string
	Password string
}

type registryDigestClient struct {
	http        *http.Client
	credentials func(registry string) (registryCredentials, bool)
}

func newRegistryDigestClient(authenticated bool) *registryDigestClient {
	c := &registryDigestClient{http: &http.Client{Timeout: 30 * time.Second}}
	if authenticated {
		c.credentials = storedRegistryCredentials
	}
	return c
}

// ManifestDigest returns the digest the registry serves for an image tag. It
// sends HEAD requests (which Docker Hub does not count against pull limits)
// and answers a Bearer or Basic challenge once.
func (c *registryDigestClient) ManifestDigest(ctx context.Context, image string) (string, error) {
	if idx := strings.Index(image, "@sha256:"); idx >= 0 {
		// Pinned by digest: the reference is its own answer.
		return image[idx+1:], nil
	}
	registry, repository, tag := parseImageReference(image)
	host := registry
	if host == "docker.io" {
		host = "registry-1.docker.io"
	}
	manifestURL := "https://" + host + "/v2/" + repository + "/manifests/" + url.PathEscape(tag)

	resp, err := c.do(ctx, http.MethodHead, manifestURL, "")
	if err != nil {
		return "", fmt.Errorf("%w: %v", errRegistryDigestUnsupported, err)
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		auth, authErr := c.authorize(ctx, registry, resp.Header.Get("Www-Authenticate"))
		if authErr != nil {
			return "", authErr
		}
		if resp, err = c.do(ctx, http.MethodHead, manifestURL, auth); err != nil {
			return "", fmt.Errorf("%w: %v", errRegistryDigestUnsupported, err)
		}
		resp.Body.Close()
		if resp.StatusCode == http.StatusOK && resp.Header.Get("Docker-Content-Digest") == "" {
			// A few registries omit the header on HEAD; hash the manifest body.
			return c.digestFromBody(ctx, manifestURL, auth)
		}
	} else if resp.StatusCode == http.StatusOK && resp.Header.Get("Docker-Content-Digest") == "" {
		return c.digestFromBody(ctx, manifestURL, "")
	}
	return digestFromResponse(resp)
}

func (c *registryDigestClient) do(ctx context.Context, method, target, auth string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", registryManifestAccept)
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	return c.http.Do(req)
}

func (c *registryDigestClient) digestFromBody(ctx context.Context, target, auth string) (string, error) {
	resp, err := c.do(ctx, http.MethodGet, target, auth)
	if err != nil {
		return "", fmt.Errorf("%w: %v", errRegistryDigestUnsupported, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return digestFromResponse(resp)
	}
	if digest := resp.Header.Get("Docker-Content-Digest"); strings.HasPrefix(digest, "sha256:") {
		return digest, nil
	}
	sum := sha256.New()
	if _, err := io.Copy(sum, io.LimitReader(resp.Body, 4<<20)); err != nil {
		return "", fmt.Errorf("read remote manifest: %v", err)
	}
	return "sha256:" + hex.EncodeToString(sum.Sum(nil)), nil
}

func digestFromResponse(resp *http.Response) (string, error) {
	switch resp.StatusCode {
	case http.StatusOK:
		digest := strings.TrimSpace(resp.Header.Get("Docker-Content-Digest"))
		if !strings.HasPrefix(digest, "sha256:") {
			return "", fmt.Errorf("remote manifest digest unavailable")
		}
		return digest, nil
	case http.StatusTooManyRequests:
		// Wording keeps IsRegistryRateLimitError stopping the fleet scan.
		return "", fmt.Errorf("remote manifest unavailable: toomanyrequests (status 429)")
	case http.StatusNotFound:
		return "", fmt.Errorf("remote manifest unavailable: tag not found in registry (status 404)")
	case http.StatusUnauthorized, http.StatusForbidden:
		return "", fmt.Errorf("remote manifest unavailable: registry denied access (status %d); log in to this registry under Settings if it is private", resp.StatusCode)
	default:
		return "", fmt.Errorf("remote manifest unavailable: registry returned status %d", resp.StatusCode)
	}
}

// authorize answers one WWW-Authenticate challenge and returns the
// Authorization header value to retry with.
func (c *registryDigestClient) authorize(ctx context.Context, registry, challenge string) (string, error) {
	scheme, params := parseAuthChallenge(challenge)
	var creds registryCredentials
	haveCreds := false
	if c.credentials != nil {
		creds, haveCreds = c.credentials(registry)
	}
	switch scheme {
	case "basic":
		if !haveCreds {
			return "", fmt.Errorf("remote manifest unavailable: registry requires a login (status 401); log in to this registry under Settings")
		}
		return "Basic " + base64.StdEncoding.EncodeToString([]byte(creds.Username+":"+creds.Password)), nil
	case "bearer":
		realm := params["realm"]
		if realm == "" {
			return "", fmt.Errorf("%w: bearer challenge without realm", errRegistryDigestUnsupported)
		}
		tokenURL, err := url.Parse(realm)
		if err != nil {
			return "", fmt.Errorf("%w: bad token realm: %v", errRegistryDigestUnsupported, err)
		}
		q := tokenURL.Query()
		if params["service"] != "" {
			q.Set("service", params["service"])
		}
		if params["scope"] != "" {
			q.Set("scope", params["scope"])
		}
		tokenURL.RawQuery = q.Encode()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, tokenURL.String(), nil)
		if err != nil {
			return "", err
		}
		if haveCreds {
			req.SetBasicAuth(creds.Username, creds.Password)
		}
		resp, err := c.http.Do(req)
		if err != nil {
			return "", fmt.Errorf("%w: token request: %v", errRegistryDigestUnsupported, err)
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusTooManyRequests {
			return "", fmt.Errorf("remote manifest unavailable: toomanyrequests (status 429)")
		}
		if resp.StatusCode != http.StatusOK {
			return "", fmt.Errorf("remote manifest unavailable: registry token request returned status %d", resp.StatusCode)
		}
		var token struct {
			Token       string `json:"token"`
			AccessToken string `json:"access_token"`
		}
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&token); err != nil {
			return "", fmt.Errorf("remote manifest unavailable: bad registry token response: %v", err)
		}
		value := token.Token
		if value == "" {
			value = token.AccessToken
		}
		if value == "" {
			return "", fmt.Errorf("remote manifest unavailable: registry returned an empty token")
		}
		return "Bearer " + value, nil
	default:
		return "", fmt.Errorf("%w: unknown auth challenge %q", errRegistryDigestUnsupported, scheme)
	}
}

// parseAuthChallenge splits `Bearer realm="x",service="y",scope="z"`.
func parseAuthChallenge(header string) (string, map[string]string) {
	header = strings.TrimSpace(header)
	params := map[string]string{}
	if header == "" {
		return "", params
	}
	scheme, rest, _ := strings.Cut(header, " ")
	for rest != "" {
		rest = strings.TrimLeft(rest, " ,")
		key, after, ok := strings.Cut(rest, "=")
		if !ok {
			break
		}
		key = strings.ToLower(strings.TrimSpace(key))
		var value string
		if strings.HasPrefix(after, `"`) {
			end := strings.Index(after[1:], `"`)
			if end < 0 {
				value, rest = after[1:], ""
			} else {
				value, rest = after[1:1+end], after[2+end:]
			}
		} else {
			value, rest, _ = strings.Cut(after, ",")
		}
		params[key] = value
	}
	return strings.ToLower(scheme), params
}

// storedRegistryCredentials reads a saved `docker login` from the Docker
// config Stack Manager uses. Credential helpers are not consulted; those
// registries fall back to the Docker CLI path.
func storedRegistryCredentials(registry string) (registryCredentials, bool) {
	raw, err := os.ReadFile(resolveDockerConfigPath())
	if err != nil {
		return registryCredentials{}, false
	}
	var cfg struct {
		Auths map[string]struct {
			Auth string `json:"auth"`
		} `json:"auths"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return registryCredentials{}, false
	}
	for key, entry := range cfg.Auths {
		if entry.Auth == "" || !registryMatchesLogin(registry, key) {
			continue
		}
		decoded, err := base64.StdEncoding.DecodeString(entry.Auth)
		if err != nil {
			continue
		}
		user, pass, ok := strings.Cut(string(decoded), ":")
		if !ok {
			continue
		}
		return registryCredentials{Username: user, Password: pass}, true
	}
	return registryCredentials{}, false
}
