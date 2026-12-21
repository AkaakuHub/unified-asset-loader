import { expect, test } from 'bun:test';
import {
	browserArtifactBinaryFileName,
	browserArtifactCompletionFileName,
} from '../../src/browser/browserArtifactOpfs.ts';
import { browserArtifactAliasStorageKey } from '../../src/domain/browserArtifactCacheStorageKey.ts';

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

test('拡張子を含め255バイト以内に収め長い識別子の末尾の差を維持する', async () => {
	for (const make of [
		browserArtifactBinaryFileName,
		browserArtifactCompletionFileName,
		browserArtifactAliasStorageKey,
	]) {
		for (const key of ['a'.repeat(250), '日本語/%'.repeat(2000)]) {
			const names = await Promise.all([make(key), make(`${key}x`), make(key)]);
			expect(new Set(names).size).toBe(2);
			for (const name of names)
				expect(new TextEncoder().encode(name).byteLength).toBeLessThanOrEqual(
					255,
				);
		}
	}
});
test('完了記録の境界値と報告された260バイトの保存名を扱う', async () => {
	const length = async (size: number) =>
		new TextEncoder().encode(
			await browserArtifactCompletionFileName('a'.repeat(size)),
		).byteLength;
	expect(await length(244)).toBe(255);
	expect(await length(245)).toBeLessThanOrEqual(255);
	expect(await length(249)).toBeLessThanOrEqual(255);
});
