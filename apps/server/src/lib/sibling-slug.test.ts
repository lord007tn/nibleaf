import { expect, it } from 'vitest';
import { nextSiblingSlug } from './sibling-slug';

it.each([
  ['Set up', [], 'set-up'],
  ['Set up', ['set-up'], 'set-up-2'],
  ['Set up', ['set-up', 'set-up-2', 'set-up-3'], 'set-up-4'],
  ['دليل البدء', [], 'دليل-البدء'],
  ['🎉', ['page'], 'page-2'],
])('gives %s the next free address beside %j', async (desired, taken, expected) => {
  expect(await nextSiblingSlug(desired, (slug) => taken.includes(slug))).toBe(expected);
  expect(await nextSiblingSlug(desired, async (slug) => taken.includes(slug))).toBe(expected);
});
