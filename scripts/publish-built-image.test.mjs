import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { publishBuiltImage } from './publish-built-image.mjs';

test('the archive is built under one name, so skopeo has one image to copy', async () => {
  const workflow = await readFile('.github/workflows/docker.yml', 'utf8');
  const build = workflow.slice(workflow.indexOf('- name: Build image archive'), workflow.indexOf('- name: Reject existing immutable image tags'));
  assert.match(build, /outputs: type=oci,dest=/);
  // A release tag such as v0.3.0 differs from the SHA tag. Both names in the archive stopped the v0.3.0 publication.
  assert.match(build, /^ {10}tags: ghcr\.io\/\$\{\{ github\.repository \}\}:\$\{\{ steps\.source\.outputs\.image_tag \}\}$/m);
  assert.doesNotMatch(build, /steps\.meta\.outputs\.tags/);
});

test('publishes the same archive to immutable and chosen tags without rebuilding', () => {
  const calls = [];
  const options = { image: 'ghcr.io/fixture/project', sha: 'a'.repeat(40), tag: 'next', archive: '/tmp/fixture.tar' };
  publishBuiltImage(options, (...args) => calls.push(args));
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every(
      ([command, args]) =>
        command === 'skopeo' && args.includes('--all') && args.includes('--preserve-digests') && args.includes('oci-archive:/tmp/fixture.tar'),
    ),
  );
  assert.equal(calls[0][1].at(-1), `docker://${options.image}:sha-${options.sha}`);
  assert.equal(calls[1][1].at(-1), `docker://${options.image}:next`);
  assert.throws(() => publishBuiltImage({ ...options, tag: '; injected' }, () => assert.fail()), /Invalid/);
});
