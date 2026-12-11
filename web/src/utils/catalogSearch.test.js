import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesCatalogQuery } from './catalogSearch.js';

const itTools = { id: 'it-tools', name: 'IT Tools', description: 'Browser toolbox', category: 'devtools', tags: ['utilities'], image: 'corentinth/it-tools:latest' };

test('matches the template id people type', () => {
  assert.equal(matchesCatalogQuery(itTools, 'it-tools'), true);
});

test('matches the display name', () => {
  assert.equal(matchesCatalogQuery(itTools, 'IT Tools'), true);
});

test('matches the image name and ignores punctuation', () => {
  assert.equal(matchesCatalogQuery(itTools, 'corentinth/it-tools'), true);
  assert.equal(matchesCatalogQuery(itTools, 'ittools'), true);
  assert.equal(matchesCatalogQuery(itTools, 'it_tools'), true);
});

test('matches several words in any order', () => {
  assert.equal(matchesCatalogQuery(itTools, 'toolbox browser'), true);
});

test('does not match unrelated text', () => {
  assert.equal(matchesCatalogQuery(itTools, 'wordpress'), false);
});

test('empty query matches everything', () => {
  assert.equal(matchesCatalogQuery(itTools, '   '), true);
});
