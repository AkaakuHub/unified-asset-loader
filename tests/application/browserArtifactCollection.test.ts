import { expect, test } from 'bun:test';
import {
	BrowserArtifactCollection,
	type BrowserArtifactRequest,
} from '../../src/application/browserArtifactCollection.ts';
import type { BrowserArtifactCollectionEntry } from '../../src/domain/browserArtifactCollectionState.ts';
import { contentArtifactLoadProgress } from '../../src/domain/contentArtifactLoadProgress.ts';

function controlled(identity: string) {
	const runs: {
		signal: AbortSignal;
		report: Parameters<BrowserArtifactRequest<object>['load']>[1];
		cacheError: Parameters<BrowserArtifactRequest<object>['load']>[2];
		result: PromiseWithResolvers<object | null>;
	}[] = [];
	const request: BrowserArtifactRequest<object> = {
		identity,
		load(signal, report, cacheError) {
			const result = Promise.withResolvers<object | null>();
			runs.push({ signal, report, cacheError, result });
			return result.promise;
		},
	};
	return {
		request,
		runs,
		run(index = 0) {
			const run = runs[index];
			if (run === undefined) throw new Error('Expected an artifact load');
			return run;
		},
	};
}

function fixture(retainLoaded: boolean | 'active', abortSignal?: AbortSignal) {
	let snapshot: ReadonlyMap<
		string,
		BrowserArtifactCollectionEntry<object>
	> = new Map();
	const failures: unknown[] = [];
	const collection = new BrowserArtifactCollection<object>({
		retainLoaded,
		abortOnFailure: true,
		...(abortSignal === undefined ? {} : { abortSignal }),
		onUpdate: (entries) => {
			snapshot = entries;
		},
		onLoadFailure: (cause) => failures.push(cause),
	});
	return { collection, snapshot: () => snapshot, failures };
}

test('現在の要求に共通する進行中・完了済みの読み込みだけを引き継ぐ', async () => {
	const { collection, snapshot } = fixture('active');
	const song = controlled('song');
	const talk = controlled('talk');
	const opening = controlled('opening');
	collection.update([song.request, talk.request]);
	const progress = contentArtifactLoadProgress({
		stage: 'transfer',
		stageCompleted: false,
		totalBytes: 10,
		transferredBytes: 4,
	});
	talk.run().report(progress);
	collection.update([opening.request, talk.request]);

	expect(song.run().signal.aborted).toBe(true);
	expect(talk.run().signal.aborted).toBe(false);
	expect(talk.runs).toHaveLength(1);
	expect(opening.runs).toHaveLength(1);
	expect(snapshot().has('song')).toBe(false);
	expect(snapshot().get('talk')?.progress).toBe(progress);

	const scene = {};
	talk.run().result.resolve(scene);
	await talk.run().result.promise;
	collection.update([talk.request, song.request]);
	expect(talk.runs).toHaveLength(1);
	expect(snapshot().get('talk')?.value).toBe(scene);
	expect(opening.run().signal.aborted).toBe(true);
	expect(song.runs).toHaveLength(2);
	collection.close();
});

test('外れた要求と同じIDが戻っても古い通知で現在の処理を中断しない', async () => {
	const { collection, snapshot, failures } = fixture('active');
	const scene = controlled('scene');
	const wave = controlled('wave');
	collection.update([scene.request, wave.request]);
	collection.update([]);
	collection.update([scene.request, wave.request]);
	const error = new Error('Abandoned request');
	scene.run().cacheError(error.message);
	scene
		.run()
		.report(
			contentArtifactLoadProgress({ stage: 'request', stageCompleted: true }),
		);
	scene.run().result.reject(error);
	wave.run().result.resolve({});
	await Promise.allSettled([
		scene.run().result.promise,
		wave.run().result.promise,
	]);

	expect(failures).toEqual([]);
	expect(scene.run(1).signal.aborted).toBe(false);
	expect(wave.run(1).signal.aborted).toBe(false);
	expect(snapshot().get('scene')?.progress).toBeNull();
	expect(snapshot().get('scene')?.cacheWriteError).toBeNull();
	expect(snapshot().get('wave')?.value).toBeNull();
	collection.close();
	expect(scene.run(1).signal.aborted).toBe(true);
});

test('親スコープの中止後は要求を開始しない', async () => {
	const parent = new AbortController();
	const { collection, snapshot } = fixture('active', parent.signal);
	const scene = controlled('scene');
	const later = controlled('later');
	collection.update([scene.request]);
	parent.abort();
	scene.run().result.resolve({});
	await scene.run().result.promise;
	expect(scene.run().signal.aborted).toBe(true);
	expect(snapshot().get('scene')?.error).not.toBeNull();
	expect(snapshot().get('scene')?.value).toBeNull();
	collection.update([later.request]);
	expect(later.runs).toHaveLength(0);
	expect(snapshot().get('later')?.error).not.toBeNull();
	collection.close();
});

test('既存の履歴保持は外れた完了済み成果物も再利用する', async () => {
	const { collection, snapshot } = fixture(true);
	const scene = controlled('scene');
	const asset = {};
	collection.update([scene.request]);
	scene.run().result.resolve(asset);
	await scene.run().result.promise;
	collection.update([]);
	collection.update([scene.request]);
	expect(scene.runs).toHaveLength(1);
	expect(snapshot().get('scene')?.value).toBe(asset);
	collection.close();
});

test('現行の要求が失敗したときは完了済みを維持して進行中の要求を中止する', async () => {
	const { collection, snapshot, failures } = fixture('active');
	const ready = controlled('ready');
	const failed = controlled('failed');
	const waiting = controlled('waiting');
	collection.update([ready.request, failed.request, waiting.request]);
	const asset = {};
	ready.run().result.resolve(asset);
	await ready.run().result.promise;
	const cause = new Error('Cannot decode');
	failed.run().result.reject(cause);
	await Promise.allSettled([failed.run().result.promise]);

	expect(failures).toEqual([cause]);
	expect(waiting.run().signal.aborted).toBe(true);
	expect(snapshot().get('failed')?.error).toBe('Cannot decode');
	expect(snapshot().get('waiting')?.error).toContain('Cannot decode');
	expect(snapshot().get('ready')?.value).toBe(asset);
	expect(snapshot().get('ready')?.error).toBeNull();
	collection.close();
});
