import test from 'node:test';
import assert from 'node:assert/strict';
import { canRunImageUpdate, canRunProjectAction, projectActionBlockedReason, updateBlockedReason, updateStatusLabel } from './updateEligibility.js';

test('controller is blocked even when a stale notice says available', () => {
  const project = { controller: true, update_status: { checked: true, available: true } };
  assert.equal(canRunImageUpdate(project), false);
  assert.match(updateBlockedReason(project), /Settings > Update/);
  assert.equal(updateStatusLabel(project), 'self-update only');
});

test('ordinary checked project with an available update is allowed', () => {
  assert.equal(canRunImageUpdate({ update_status: { checked: true, available: true } }), true);
});

test('controller cannot be started, stopped or restarted from stack actions', () => {
  const project = { controller: true, containers: [{}, {}] };
  for (const action of ['up', 'restart', 'down', 'pull', 'update']) {
    assert.equal(canRunProjectAction(project, action), false, action);
  }
  assert.match(projectActionBlockedReason(project, 'down'), /Settings > Update/);
});

test('stop and restart need containers, start stays available', () => {
  const stopped = { containers: [] };
  assert.equal(canRunProjectAction(stopped, 'down'), false);
  assert.equal(canRunProjectAction(stopped, 'restart'), false);
  assert.equal(canRunProjectAction(stopped, 'up'), true);
  const running = { containers: [{ state: 'running' }] };
  assert.equal(canRunProjectAction(running, 'down'), true);
  assert.equal(canRunProjectAction(running, 'restart'), true);
  assert.equal(canRunProjectAction(running, 'up'), true);
});
