import { expect, test } from 'bun:test';
import { createBrowserArtifactAliasInvalidation } from '../../src/domain/browserArtifactAliasInvalidation.ts';

test('runPrefixes marks matching aliases as invalidated during removal and restores afterwards', async () => {
	const invalidation = createBrowserArtifactAliasInvalidation();
	expect(invalidation.isInvalidated('catalog:v1:a')).toBe(false);
	expect(invalidation.isInvalidated('other:a')).toBe(false);

	await invalidation.runPrefixes(['catalog:v1:'], async () => {
		expect(invalidation.isInvalidated('catalog:v1:a')).toBe(true);
		expect(invalidation.isInvalidated('catalog:v1:b')).toBe(true);
		expect(invalidation.isInvalidated('catalog:v2:a')).toBe(false);
		expect(invalidation.isInvalidated('other:a')).toBe(false);
	});

	expect(invalidation.isInvalidated('catalog:v1:a')).toBe(false);
});

test('overlapping runPrefixes preserves invalidation until all removals finish', async () => {
	const invalidation = createBrowserArtifactAliasInvalidation();
	let releaseFirst!: () => void;
	const first = invalidation.runPrefixes(
		['catalog:'],
		() =>
			new Promise<void>((resolve) => {
				releaseFirst = resolve;
			}),
	);
	await invalidation.runPrefixes(['catalog:'], async () => {
		expect(invalidation.isInvalidated('catalog:a')).toBe(true);
	});
	expect(invalidation.isInvalidated('catalog:a')).toBe(true);
	releaseFirst();
	await first;
	expect(invalidation.isInvalidated('catalog:a')).toBe(false);
});
