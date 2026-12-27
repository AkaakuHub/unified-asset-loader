import { describe, expect, test } from 'bun:test';
import {
	browserArtifactParallelism,
	browserArtifactResourceCapacity,
	browserArtifactResponseActiveBytes,
	browserArtifactTransferActiveBytes,
	browserArtifactWriteBatchSize,
} from '../../src/domain/browserArtifactResourceCapacity.ts';

describe('browser artifact resource capacity', () => {
	test('CPU数とchunk batchの最大保持量から処理容量を決定する', () => {
		expect(browserArtifactParallelism(1)).toBe(1);
		expect(browserArtifactParallelism(4)).toBe(4);
		expect(browserArtifactParallelism(32)).toBe(32);
		expect(
			browserArtifactResourceCapacity({
				hardwareConcurrency: 16,
				deviceMemoryGibibytes: undefined,
				platform: 'MacIntel',
			}),
		).toEqual({
			parallelism: 16,
			fileParallelism: 8,
			scenePreparationParallelism: 8,
			sourcePreparationParallelism: 100,
			rangeParallelism: 4,
			maximumConcurrentTransfers: 100,
			maximumActiveBytes: 16 * 4 * 4 * 1024 * 1024,
		});
	});

	test('deviceMemoryが使える場合だけ低memory端末の同時保持量を抑える', () => {
		expect(
			browserArtifactResourceCapacity({
				hardwareConcurrency: 8,
				deviceMemoryGibibytes: 0.5,
				platform: 'MacIntel',
			}),
		).toEqual({
			parallelism: 8,
			fileParallelism: 4,
			scenePreparationParallelism: 4,
			sourcePreparationParallelism: 100,
			rangeParallelism: 3,
			maximumConcurrentTransfers: 100,
			maximumActiveBytes: 64 * 1024 * 1024,
		});
	});

	test('iPhoneはsceneとsourceを1件ずつ準備する', () => {
		expect(
			browserArtifactResourceCapacity({
				hardwareConcurrency: 8,
				deviceMemoryGibibytes: undefined,
				platform: 'iPhone',
			}),
		).toMatchObject({
			scenePreparationParallelism: 1,
			sourcePreparationParallelism: 1,
		});
	});
});

test('artifact全容量ではなく保存中と先読み中のrange batchを保持量にする', () => {
	expect(browserArtifactTransferActiveBytes(8_000, 4, 4_000)).toBe(8_000);
	expect(browserArtifactTransferActiveBytes(80_000, 4, 4_000)).toBe(32_000);
});

test('フルレスポンスは実サイズを同時保持量にする', () => {
	expect(browserArtifactResponseActiveBytes(80_000)).toBe(80_000);
});

test('保存バッチはCPU・メモリ・端末の準備上限を超えない', () => {
	const size = (
		hardwareConcurrency: number,
		deviceMemoryGibibytes: number | undefined,
		platform: string,
	) =>
		browserArtifactWriteBatchSize(
			browserArtifactResourceCapacity({
				hardwareConcurrency,
				deviceMemoryGibibytes,
				platform,
			}),
		);
	expect(size(1, 0.25, 'Linux')).toBe(1);
	expect(size(6, undefined, 'iPhone')).toBe(1);
	expect(size(4, 2, 'Linux')).toBe(2);
	expect(size(16, 8, 'MacIntel')).toBe(4);
	expect(size(64, 8, 'Linux')).toBe(8);
	expect(size(128, 0.25, 'Linux')).toBe(8);
});

test('iOSの端末名が異なる場合もシーンと原本を同時に複数準備しない', () => {
	for (const device of [
		{ platform: 'iPad' },
		{ platform: 'MacIntel', maxTouchPoints: 5 },
		{
			platform: '',
			userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
		},
		{ platform: 'iOS' },
	]) {
		const capacity = browserArtifactResourceCapacity({
			...device,
			hardwareConcurrency: 8,
			deviceMemoryGibibytes: undefined,
		});
		expect(capacity.scenePreparationParallelism).toBe(1);
		expect(capacity.sourcePreparationParallelism).toBe(1);
		expect(browserArtifactWriteBatchSize(capacity)).toBe(1);
	}
});
