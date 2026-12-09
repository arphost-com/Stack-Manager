import assert from 'node:assert/strict';
import test from 'node:test';
import { templateEnvironment } from './templateEnvironment.js';

test('catalog environment help follows Compose requirements and template comments', () => {
  const fields = templateEnvironment({
    env_content: '# Request the search base URL.\nSEARXNG_ENDPOINT=\n\nPORT=3002\nPASSWORD=change-me\n',
    compose_content: [
      'PORT: ${PORT:-3002}',
      'SEARXNG_ENDPOINT: ${SEARXNG_ENDPOINT:-}',
      'PASSWORD: ${PASSWORD:-change-me}',
      'REQUIRED: ${REQUIRED:?supply a value}',
      'COMMAND: echo $${CONTAINER_VARIABLE}',
    ].join('\n'),
  });
  assert.deepEqual(fields, [
    { key: 'SEARXNG_ENDPOINT', setting: 'Blank by default', help: 'Request the search base URL.' },
    { key: 'PORT', setting: '3002', help: '' },
    { key: 'PASSWORD', setting: 'Replace placeholder', help: '' },
    { key: 'REQUIRED', setting: 'Required for Compose', help: '' },
  ]);
});
