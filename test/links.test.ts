import assert from 'node:assert/strict';
import test from 'node:test';
import { splitLinks } from '../web/src/lib/links.ts';

test('URLs in a message become links without the punctuation around them', () => {
  assert.deepEqual(splitLinks('更新: https://example.com/releases\n詳細は（https://example.com/a.html）。See http://example.com/b.'), [
    { text: '更新: ', url: false },
    { text: 'https://example.com/releases', url: true },
    { text: '\n詳細は（', url: false },
    { text: 'https://example.com/a.html', url: true },
    { text: '）。See ', url: false },
    { text: 'http://example.com/b', url: true },
    { text: '.', url: false },
  ]);
  assert.deepEqual(splitLinks('no links'), [{ text: 'no links', url: false }]);
});
