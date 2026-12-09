import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import test from 'node:test';

const require = createRequire('/tmp/stack-manager-browser/package.json');
const { chromium } = require('playwright');
const site = 'http://stack-manager.test';
const dist = resolve(process.argv[2]);
const projectPath = '/api/v1/projects/config-fixture';
const filePath = projectPath + '/files/content';
const jobPath = projectPath + '/jobs/up';

for (const [state, expected, other] of [
  ['exited', 'Start', 'Apply changes'],
  ['running', 'Apply changes', 'Start'],
]) {
  test('saving .env offers ' + expected + ' for a ' + state + ' stack', { timeout: 30_000 }, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(10_000);
      await page.addInitScript(() => localStorage.setItem('cm_token', 'fixture-session'));

      let content = 'CONFIG_SMOKE_VALUE=before\n';
      let startRequests = 0;
      await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== site) return route.abort();

        const path = url.pathname;
        if (!path.startsWith('/api/v1/')) {
          const file = path === '/projects/config-fixture'
            ? resolve(dist, 'index.html')
            : resolve(dist, '.' + path);
          if (!file.startsWith(dist + sep)) return route.abort();
          if (!existsSync(file)) return route.fulfill({ status: 404 });
          return route.fulfill({ path: file });
        }

        const respond = data => route.fulfill({ json: { status: 'ok', data } });
        if (path === projectPath) {
          return respond({ name: 'config-fixture', dir: '/stacks/config-fixture', compose_file: '/stacks/config-fixture/compose.yml', state });
        }
        if (path === projectPath + '/files') return respond([{ name: '.env', editable: true, size: content.length }]);
        if (path === filePath && request.method() === 'PUT') {
          const update = request.postDataJSON();
          assert.equal(update.path, '.env');
          content = update.content;
          return respond({ saved: true });
        }
        if (path === filePath) return respond({ content });
        if (path === jobPath && request.method() === 'POST') {
          startRequests++;
          return respond({ id: 'fixture-job', status: 'running' });
        }
        if (path === '/api/v1/jobs/fixture-job') return respond({ id: 'fixture-job', status: 'completed', success: true });
        if (path.endsWith('/auth/me')) return respond({ username: 'fixture-user', role: 'admin' });
        if (request.method() === 'GET') return respond([]);
        return route.fulfill({ status: 404 });
      });

      await page.goto(site + '/projects/config-fixture?tab=config');
      const editor = page.getByRole('textbox', { name: 'Edit the selected project configuration file.' });
      await editor.fill('CONFIG_SMOKE_VALUE=after\n');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const notice = page.getByText('Saved .env.', { exact: true }).locator('..');
      const apply = notice.getByRole('button', { name: expected, exact: true });
      await apply.waitFor({ state: 'visible' });
      assert.equal(await notice.getByRole('button', { name: other, exact: true }).count(), 0);
      assert.equal(content, 'CONFIG_SMOKE_VALUE=after\n');
      assert.equal(startRequests, 0);

      const startResponse = page.waitForResponse(response => new URL(response.url()).pathname === jobPath);
      await apply.click();
      assert.equal((await startResponse).ok(), true);
      assert.equal(startRequests, 1);
    } finally {
      await browser.close();
    }
  });
}
