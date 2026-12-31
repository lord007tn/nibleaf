import assert from 'node:assert/strict';
import test from 'node:test';
import { reportRestoreFailure } from './report-restore-drill.mjs';

const input = { repository: 'example/docs', runUrl: 'https://example.test/run/123', log: 'synthetic failure' };
for (const state of ['OPEN', 'CLOSED']) {
  test(`comments on the exact tracking title (${state}) instead of opening another issue`, () => {
    const calls = [];
    const gh = (args, body) => {
      calls.push({ args, body });
      return JSON.stringify([
        { number: 1, title: 'Self-host restore drill failures elsewhere', state: 'OPEN' },
        { number: 2, title: 'Self-host restore drill failures', state },
      ]);
    };
    reportRestoreFailure(input, gh);
    assert.equal(
      calls.some(({ args }) => args[1] === 'create'),
      false,
    );
    assert.equal(
      calls.some(({ args }) => args[1] === 'reopen'),
      state === 'CLOSED',
    );
    const comment = calls.find(({ args }) => args[1] === 'comment');
    assert.equal(comment.args[2], '2');
    assert.match(comment.body, /synthetic failure/);
    assert.match(comment.body, /https:\/\/example.test\/run\/123/);
  });
}
test('creates one tracking issue when no exact title exists, preserving failure output', () => {
  const calls = [];
  reportRestoreFailure(input, (args, body) => {
    calls.push({ args, body });
    return '[]';
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args[1], 'create');
  assert.match(calls[1].body, /synthetic failure/);
});
test('a failed script check without a receipt directs operators to the run', () => {
  let report;
  reportRestoreFailure({ ...input, subject: 'Release acceptance', log: undefined }, (_args, body) => {
    report = body;
    return '[]';
  });
  assert.ok(report.includes(input.runUrl));
  assert.doesNotMatch(report, /artifact|receipt|undefined/);
});

test('another scheduled check tracks its failures under its own title', () => {
  const calls = [];
  const gh = (args, body) => {
    calls.push({ args, body });
    return JSON.stringify([{ number: 2, title: 'Self-host restore drill failures', state: 'OPEN' }]);
  };
  reportRestoreFailure({ ...input, title: 'Release acceptance failures', subject: 'Release acceptance' }, gh);
  assert.ok(calls[0].args.includes('"Release acceptance failures" in:title'));
  assert.deepEqual(calls[1].args.slice(0, 2), ['issue', 'create']);
  assert.ok(calls[1].args.includes('Release acceptance failures'));
  assert.match(calls[1].body, /^Release acceptance failed: https:/);
});
