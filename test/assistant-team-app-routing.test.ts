import test from 'node:test';
import assert from 'node:assert/strict';
import { routeAppMessage } from '../src/assistant-teams/app-routing.js';

test('without a decision model a message typed in the app is filed, never asked about', async () => {
  const open = (id: string) => ({ id, title: id, lastAsked: 'Check the mail.', lastAnswer: 'Which account?' });
  assert.deepEqual(await routeAppMessage('team', 'The work one.', []), { kind: 'new' });
  assert.deepEqual(await routeAppMessage('team', 'The work one.', [open('latest'), open('older')]), { kind: 'continue', subjectId: 'latest' });
});
