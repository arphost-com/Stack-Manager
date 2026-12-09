import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectConfigApplyLabel } from './projectConfigApply.js';

const project = { compose_file: '/stacks/example/compose.yaml', state: 'exited' };

test('saved Compose files offer Start when stopped and Apply changes when active', () => {
  assert.equal(projectConfigApplyLabel(project, '.env'), 'Start');
  for (const state of ['running', 'restarting', 'paused']) {
    const active = { ...project, state };
    assert.equal(projectConfigApplyLabel(active, '.env'), 'Apply changes');
    assert.equal(projectConfigApplyLabel(active, 'compose.yaml'), 'Apply changes');
    assert.equal(projectConfigApplyLabel(active, 'compose.override.yml'), 'Apply changes');
  }
});

test('ordinary file saves and the controller do not offer stack recreation', () => {
  assert.equal(projectConfigApplyLabel(project, 'compose.yml'), '');
  assert.equal(projectConfigApplyLabel(project, 'README.md'), '');
  assert.equal(projectConfigApplyLabel({ ...project, controller: true }, '.env'), '');
});

test('the configuration editor uses the project Start job instead of shell instructions', () => {
  const page = readFileSync(new URL('../pages/ProjectDetail.jsx', import.meta.url), 'utf8');
  assert.match(page, /onApplyConfiguration=\{\(\) => runAction\('up'\)\}/);
  assert.match(page, /savedFile === selectedFile/);
  assert.doesNotMatch(page, /After saving, run/);
});
