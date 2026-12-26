import { describe, expect, it } from 'vitest';
import { hasUnpublishedChanges, pendingState } from './pending';

const live = { hasBaseline: true, lastVersion: 3, upToDate: true, changes: [] };

describe('pendingState', () => {
  it('says nothing until the check answers', () => {
    expect(pendingState(undefined)).toEqual({ kind: 'unknown' });
  });

  it('leaves a never-published site to the first-publish flow', () => {
    expect(pendingState({ ...live, hasBaseline: false, lastVersion: null, changes: [{ id: 'a', status: 'added' }] })).toEqual({
      kind: 'neverPublished',
    });
  });

  it('counts changed pages against the live version', () => {
    const state = pendingState({
      ...live,
      upToDate: false,
      changes: [
        { id: 'a', status: 'modified' },
        { id: 'b', status: 'added' },
      ],
    });
    expect(state).toEqual({ kind: 'changes', count: 2, liveVersion: 3 });
    expect(hasUnpublishedChanges(state)).toBe(true);
  });

  it('still reports a site that is behind when only navigation or settings changed', () => {
    const state = pendingState({ ...live, upToDate: false });
    expect(state).toEqual({ kind: 'siteOnly', liveVersion: 3 });
    expect(hasUnpublishedChanges(state)).toBe(true);
  });

  it('reports an up-to-date site', () => {
    const state = pendingState(live);
    expect(state).toEqual({ kind: 'upToDate', liveVersion: 3 });
    expect(hasUnpublishedChanges(state)).toBe(false);
  });
});
