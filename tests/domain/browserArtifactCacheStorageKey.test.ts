import { expect, test } from 'bun:test';
import {
	browserArtifactAliasStorageKey,
	browserArtifactStorageNames,
} from '../../src/domain/browserArtifactCacheStorageKey.ts';

test('aliasから同じOPFS保存keyを直接決定する', async () => {
	const alias = 'quest-live-stage-skill-effect:スペシャル/10314021';
	const key = await browserArtifactAliasStorageKey(alias);

	expect(await browserArtifactAliasStorageKey(alias)).toBe(key);
	expect(key).not.toContain('/');
	expect(key).toEndWith('.json');
});

test('異なるaliasを同じOPFS保存keyへ変換しない', async () => {
	expect(await browserArtifactAliasStorageKey('stage:ios')).not.toBe(
		await browserArtifactAliasStorageKey('stage/android'),
	);
});

test('空aliasのOPFS保存keyを作らない', async () => {
	await expect(browserArtifactAliasStorageKey('')).rejects.toThrow();
});

test('全種類の保存名で同一の識別子を使い、最長の拡張子込みで255バイトまでに収める', async () => {
	const encoder = new TextEncoder();
	for (const key of [
		'a'.repeat(244),
		'a'.repeat(245),
		'a'.repeat(249),
		'あ'.repeat(28),
		'日本語/%📝'.repeat(2000),
		'?&#'.repeat(200),
		`image.${'x'.repeat(10000)}`,
	]) {
		const names = await browserArtifactStorageNames(key);
		const files = [
			...Object.values(names),
			await browserArtifactAliasStorageKey(key),
		];
		const stems = new Set(
			files.map((name) => name.slice(0, name.lastIndexOf('.'))),
		);
		expect(stems.size).toBe(1);
		expect(new Set(Object.values(names)).size).toBe(3);
		for (const name of files)
			expect(encoder.encode(name).byteLength).toBeLessThanOrEqual(255);
	}
	const boundary = await browserArtifactStorageNames('a'.repeat(244));
	expect(encoder.encode(boundary.completion).length).toBe(255);
});
test('長い識別子の末尾が異なる場合は区別し、再取得では同じ名前を返す', async () => {
	const prefix = 'あ/'.repeat(300);
	const names = await Promise.all(
		[prefix, `${prefix}a`, `${prefix}b`, prefix].map(
			browserArtifactStorageNames,
		),
	);
	expect(new Set(names.map((n) => n.binary)).size).toBe(3);
});
