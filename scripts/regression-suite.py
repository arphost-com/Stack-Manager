#!/usr/bin/env python3
"""End to end regression suite for Stack Manager.

Runs against a live Stack Manager API (docker02 in CI) the way the dashboard
does. Every project it creates is named sm-regress-<pipeline>-* and is removed
at the end, even when a step fails. Requirement IDs (R1..R19) refer to the
Stack Manager requirements and build spec document.

Environment:
  SM_API        base URL, for example https://127.0.0.1:8993/api/v1
  SM_API_KEY    API key (read from the environment, never from argv)
  SM_PREFIX     project name prefix, default sm-regress
  SM_CONTROLLER controller project name, default stack-manager
"""

import json
import os
import socket
import ssl
import sys
import time
import urllib.error
import urllib.request

API = os.environ.get("SM_API", "https://127.0.0.1:8993/api/v1").rstrip("/")
if not API.startswith(("https://127.0.0.1:", "https://localhost:")):
    # The suite only ever talks to the Stack Manager on the runner host.
    raise SystemExit("SM_API must be https://127.0.0.1:<port>/... or https://localhost:<port>/...")
KEY = os.environ.get("SM_API_KEY", "")
PREFIX = os.environ.get("SM_PREFIX", "sm-regress")
# Projects from earlier runs that died before cleanup share this base prefix.
SWEEP_PREFIX = os.environ.get("SM_SWEEP_PREFIX", "sm-regress-")
CONTROLLER = os.environ.get("SM_CONTROLLER", "stack-manager")
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE  # local self-signed listener on the runner host

REGISTRY = f"{PREFIX}-registry"
CONFLICT = f"{PREFIX}-conflict"
BUILD = f"{PREFIX}-build"
CREATED = []
SCHEDULES = []
RESULTS = []


class StepFailed(Exception):
    pass


def call(method, path, body=None, expect_ok=True, timeout=900):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("X-API-Key", KEY)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        # API is pinned to the local Stack Manager above; path parts are fixed
        # strings plus project names this script creates.
        with urllib.request.urlopen(req, context=CTX, timeout=timeout) as res:  # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
            raw = res.read().decode(errors="replace")
            status = res.status
    except urllib.error.HTTPError as err:
        raw = err.read().decode(errors="replace")
        status = err.code
    try:
        parsed = json.loads(raw) if raw else {}
    except ValueError:
        parsed = {"raw": raw}
    payload = parsed.get("data", parsed) if isinstance(parsed, dict) else parsed
    if expect_ok and not 200 <= status < 300:
        raise StepFailed(f"{method} {path} returned {status}: {raw[:400]}")
    return status, payload


def step(req_ids, name):
    def wrap(fn):
        def run():
            started = time.time()
            try:
                fn()
            except Exception as exc:  # noqa: BLE001 - report every failure
                RESULTS.append((req_ids, name, False, str(exc)))
                print(f"FAIL [{req_ids}] {name}: {exc}", flush=True)
                return False
            RESULTS.append((req_ids, name, True, f"{time.time() - started:.0f}s"))
            print(f"PASS [{req_ids}] {name} ({time.time() - started:.0f}s)", flush=True)
            return True
        run.__name__ = fn.__name__
        return run
    return wrap


def free_port():
    for port in range(18400, 18900):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("0.0.0.0", port))
            except OSError:
                continue
            return port
    raise StepFailed("no free port between 18400 and 18900")


def run_job(project, action, timeout=0, wait=1200):
    _, job = call("POST", f"/projects/{project}/jobs/{action}?timeout={timeout}")
    job_id = job["id"]
    deadline = time.time() + wait
    while time.time() < deadline:
        _, job = call("GET", f"/jobs/{job_id}")
        if job.get("status") != "running":
            return job
        time.sleep(3)
    raise StepFailed(f"{action} on {project} still running after {wait}s")


def project(name):
    _, data = call("GET", f"/projects/{name}")
    return data


def running_containers(name):
    p = project(name)
    return [c for c in (p.get("containers") or []) if str(c.get("state", "")).lower() == "running"]


def create(name, compose, env=""):
    call("POST", "/projects", {"name": name, "compose_content": compose, "env_content": env, "overwrite": True})
    if name not in CREATED:
        CREATED.append(name)


def template(template_id):
    _, data = call("GET", f"/stack-templates/{template_id}")
    return data


STATE = {}


@step("R9", "install IT Tools from the catalog on a free port")
def install_registry_app():
    t = template("it-tools")
    port = free_port()
    STATE["port"] = port
    env = (t.get("env_content") or "").replace("IT_TOOLS_PORT=8080", f"IT_TOOLS_PORT={port}")
    if f"IT_TOOLS_PORT={port}" not in env:
        env += f"\nIT_TOOLS_PORT={port}\n"
    create(REGISTRY, t["compose_content"], env)
    job = run_job(REGISTRY, "up")
    if not job.get("success"):
        raise StepFailed(f"up failed: {job.get('error')}")
    if not running_containers(REGISTRY):
        raise StepFailed("no running container after up")


@step("R9 R15", "a host port conflict fails with a reason that names the port")
def port_conflict():
    if "port" not in STATE:
        raise StepFailed("skipped because the registry app did not install")
    t = template("it-tools")
    create(CONFLICT, t["compose_content"], f"IT_TOOLS_PORT={STATE['port']}\n")
    job = run_job(CONFLICT, "up")
    if job.get("success"):
        raise StepFailed("up succeeded on a port that is already published")
    text = (job.get("error", "") + job.get("output", "")).lower()
    if "port is already allocated" not in text and "address already in use" not in text:
        raise StepFailed(f"error does not explain the conflict: {job.get('error')}")


@step("R1 R3", "Check for Updates checks a project that has no schedule")
def fleet_check():
    _, schedules = call("GET", "/schedules")
    if any(s.get("project") == REGISTRY for s in (schedules or [])):
        raise StepFailed("the regression project unexpectedly has a schedule")
    before = running_containers(REGISTRY)
    deadline = time.time() + 420  # the fleet check has a five minute cooldown
    while True:
        _, summary = call("POST", "/updates/check")
        status = project(REGISTRY).get("update_status") or {}
        if status.get("checked"):
            break
        if time.time() > deadline:
            raise StepFailed(f"project still not checked; last summary: {json.dumps(summary)[:300]}")
        time.sleep(30)
    after = running_containers(REGISTRY)
    if [c.get("id") for c in before] != [c.get("id") for c in after]:
        raise StepFailed("the check recreated a container")


@step("R5 R6 R7", "Pull, Update, Restart, Stop and Start on the registry app")
def lifecycle():
    for action in ("pull", "update", "restart"):
        job = run_job(REGISTRY, action)
        if not job.get("success"):
            raise StepFailed(f"{action} failed: {job.get('error')}")
    job = run_job(REGISTRY, "down")
    if not job.get("success") or running_containers(REGISTRY):
        raise StepFailed(f"stop failed or left containers running: {job.get('error')}")
    job = run_job(REGISTRY, "up")
    if not job.get("success") or not running_containers(REGISTRY):
        raise StepFailed(f"start failed: {job.get('error')}")


@step("R8 R10", "a stack that builds from a GitHub context comes up with timeout 0")
def github_build():
    compose = (
        "services:\n"
        "  hello:\n"
        "    build:\n"
        "      context: https://github.com/crccheck/docker-hello-world.git\n"
        f"    image: {BUILD}:local\n"
    )
    create(BUILD, compose)
    job = run_job(BUILD, "up", timeout=0)
    if not job.get("success"):
        raise StepFailed(f"build up failed: {job.get('error')}")


@step("R12 R13", "a check schedule runs on demand and its output ends with the result")
def schedule_run():
    _, saved = call("POST", "/schedules", {
        "project": REGISTRY, "action": "check", "enabled": True,
        "cadence": "daily", "time_of_day": "03:17", "interval_minutes": 0, "timeout_seconds": 0,
    })
    sid = saved.get("id")
    if not sid:
        raise StepFailed(f"schedule was not saved: {saved}")
    SCHEDULES.append(sid)
    call("POST", f"/schedules/{sid}/run")
    deadline = time.time() + 300
    while time.time() < deadline:
        _, runs = call("GET", "/schedules/history?limit=50")
        mine = [r for r in (runs or []) if r.get("schedule_id") == sid]
        if mine and mine[0].get("status") not in ("started", "running", ""):
            run = mine[0]
            if not run.get("success"):
                raise StepFailed(f"scheduled check failed: {run.get('error')}")
            if "update" not in (run.get("output") or "").lower()[-2000:]:
                raise StepFailed("run output does not end with the check result")
            return
        time.sleep(5)
    raise StepFailed("scheduled check did not finish in 300s")


@step("R16", "controller pull, update, stop and restart are refused")
def controller_guard():
    for action in ("pull", "update", "down", "restart"):
        status, body = call("POST", f"/projects/{CONTROLLER}/jobs/{action}", expect_ok=False)
        if 200 <= status < 300:
            raise StepFailed(f"{action} on the controller was accepted: {json.dumps(body)[:200]}")


@step("R11", "the catalog API returns IT Tools by its id")
def catalog_id():
    t = template("it-tools")
    if t.get("id") != "it-tools":
        raise StepFailed(f"unexpected template: {t.get('id')}")


def regression_projects(prefix):
    _, projects = call("GET", "/projects?include_inactive=true", expect_ok=False)
    return [p["name"] for p in (projects or []) if isinstance(p, dict) and str(p.get("name", "")).startswith(prefix)]


def delete_project(name):
    # Deletion requires the project to be inactive. stop_first runs compose
    # down before the folder is removed.
    call("PUT", f"/projects/{name}/inactive", {"inactive": True}, expect_ok=False)
    status, body = call("DELETE", f"/projects/{name}", {"confirm_name": name, "stop_first": True}, expect_ok=False)
    if not 200 <= status < 300:
        print(f"  delete {name} returned {status}: {json.dumps(body)[:300]}", flush=True)


def cleanup():
    for sid in SCHEDULES:
        call("DELETE", f"/schedules/{sid}", expect_ok=False)
    for name in sorted(set(CREATED) | set(regression_projects(SWEEP_PREFIX))):
        try:
            delete_project(name)
        except Exception as exc:  # noqa: BLE001 - keep cleaning the rest
            print(f"  cleanup {name}: {exc}", flush=True)
    return regression_projects(SWEEP_PREFIX)


@step("R19", "every regression project is deleted")
def deleted():
    leftovers = cleanup()
    if leftovers:
        raise StepFailed(f"projects left behind: {leftovers}")


def main():
    if not KEY:
        print("SM_API_KEY is not set", file=sys.stderr)
        return 2
    steps = [install_registry_app, port_conflict, fleet_check, lifecycle, github_build,
             schedule_run, controller_guard, catalog_id]
    try:
        for fn in steps:
            fn()
    finally:
        deleted()
    failed = [r for r in RESULTS if not r[2]]
    print("\nRegression summary")
    for req_ids, name, ok, detail in RESULTS:
        print(f"  {'PASS' if ok else 'FAIL'}  {req_ids:<10} {name}  ({detail})")
    print(f"{len(RESULTS) - len(failed)} passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
