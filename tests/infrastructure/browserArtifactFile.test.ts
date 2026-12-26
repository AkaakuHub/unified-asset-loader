import { expect, test } from 'bun:test';
import {
	inspectBrowserArtifactFile,
	prepareWriteChunks,
	readBrowserArtifactFile,
	writeBrowserArtifactFileChunks,
} from '../../src/browser/browserArtifactFile.ts';
import type { BrowserArtifactReference } from '../../src/domain/browserArtifactReference.ts';

test('prepareWriteChunks copies chunk buffers when transfer is false', () => {
	const bytes = new Uint8Array([1, 2, 3, 4]);
	const prepared = prepareWriteChunks([{ index: 0, bytes }], false);
	expect(prepared).toHaveLength(1);
	expect(prepared[0]?.bytes).not.toBe(bytes.buffer);
	expect(new Uint8Array(prepared[0]?.bytes ?? new ArrayBuffer(0))).toEqual(
		bytes,
	);
});

test('prepareWriteChunks reuses whole exclusive ArrayBuffers when transfer is true', () => {
	const first = new Uint8Array([1, 2, 3]);
	const second = new Uint8Array([4, 5, 6]);
	const prepared = prepareWriteChunks(
		[
			{ index: 0, bytes: first },
			{ index: 1, bytes: second },
		],
		true,
	);
	expect(prepared[0]?.bytes).toBe(first.buffer);
	expect(prepared[1]?.bytes).toBe(second.buffer);
});

test('prepareWriteChunks falls back to copying subarrays and duplicate buffers when transfer is true', () => {
	const shared = new Uint8Array([1, 2, 3, 4]);
	const sub = shared.subarray(1, 3);
	const duplicate = new Uint8Array([7, 8]);
	const prepared = prepareWriteChunks(
		[
			{ index: 0, bytes: sub },
			{ index: 1, bytes: duplicate },
			{ index: 2, bytes: new Uint8Array(duplicate.buffer) },
		],
		true,
	);
	expect(prepared[0]?.bytes).not.toBe(shared.buffer);
	expect(new Uint8Array(prepared[0]?.bytes ?? new ArrayBuffer(0))).toEqual(
		new Uint8Array([2, 3]),
	);
	expect(prepared[1]?.bytes).toBe(duplicate.buffer);
	expect(prepared[2]?.bytes).not.toBe(duplicate.buffer);
	expect(new Uint8Array(prepared[2]?.bytes ?? new ArrayBuffer(0))).toEqual(
		duplicate,
	);
});

type PostedMessage = Readonly<{
	id: number;
	operation: 'inspect' | 'read' | 'write';
	artifact: Readonly<{ artifactKey: string; size: number }>;
	chunks?: readonly Readonly<{ index: number; bytes: ArrayBuffer }>[];
}>;

class MockArtifactWorker {
	readonly posted: PostedMessage[] = [];
	terminated = false;
	readonly #listeners = new Map<string, Set<(event: unknown) => void>>();

	addEventListener(type: string, listener: (event: unknown) => void): void {
		let set = this.#listeners.get(type);
		if (set === undefined) {
			set = new Set();
			this.#listeners.set(type, set);
		}
		set.add(listener);
	}

	postMessage(message: PostedMessage): void {
		this.posted.push(message);
	}

	terminate(): void {
		this.terminated = true;
	}

	emitMessage(data: unknown): void {
		for (const listener of this.#listeners.get('message') ?? []) {
			listener({ data });
		}
	}

	emitError(message: string): void {
		for (const listener of this.#listeners.get('error') ?? []) {
			listener({ message });
		}
	}
}

function artifactReference(
	url: string,
	size: number,
): BrowserArtifactReference {
	return {
		assetPath: url,
		checksum: 'v1',
		size,
		url: null,
	};
}

test('pipelines multiple inspect/read requests on a single worker, retries all on worker failure, and preserves onReturnedBuffers', async () => {
	const createdWorkers: MockArtifactWorker[] = [];
	const originalWorker = globalThis.Worker;
	const originalHardwareConcurrency = Object.getOwnPropertyDescriptor(
		navigator,
		'hardwareConcurrency',
	);
	Object.defineProperty(navigator, 'hardwareConcurrency', {
		configurable: true,
		value: 2,
	});
	globalThis.Worker = class extends MockArtifactWorker {
		constructor() {
			super();
			createdWorkers.push(this);
		}
	} as unknown as typeof Worker;

	try {
		const firstInspect = inspectBrowserArtifactFile(
			artifactReference('https://example.test/a.bin', 4),
		);
		const same = Array.from({ length: 7 }, () =>
			inspectBrowserArtifactFile(
				artifactReference('https://example.test/a.bin', 4),
			),
		);
		const secondRead = readBrowserArtifactFile(
			artifactReference('https://example.test/b.bin', 3),
		);
		const thirdInspect = inspectBrowserArtifactFile(
			artifactReference('https://example.test/c.bin', 4),
		);

		await Promise.resolve();
		expect(createdWorkers).toHaveLength(1);
		const firstWorker = createdWorkers[0];
		expect(firstWorker?.posted).toHaveLength(3);

		const [req1, req2, req3] = firstWorker?.posted ?? [];
		expect(req1?.operation).toBe('inspect');
		expect(req2?.operation).toBe('read');
		expect(req3?.operation).toBe('inspect');

		// Resolve out of order by request ID
		firstWorker?.emitMessage({
			id: req3?.id,
			ok: true,
			result: { missingIndexes: [], complete: true },
		});
		firstWorker?.emitMessage({
			id: req2?.id,
			ok: true,
			result: { binary: new Uint8Array([9, 8, 7]).buffer },
		});
		firstWorker?.emitMessage({
			id: req1?.id,
			ok: true,
			result: { missingIndexes: [0], complete: false },
		});

		expect(await Promise.all(same)).toEqual(Array(7).fill(await firstInspect));
		expect(await firstInspect).toEqual({
			missingIndexes: [0],
			complete: false,
		});
		expect(await secondRead).toEqual({
			kind: 'complete',
			binary: new Uint8Array([9, 8, 7]),
		});
		expect(await thirdInspect).toEqual({
			missingIndexes: [],
			complete: true,
		});

		// Worker failure rejects all in-flight requests and retries on a new worker
		const retryRead1 = readBrowserArtifactFile(
			artifactReference('https://example.test/r1.bin', 2),
		);
		const retryRead2 = readBrowserArtifactFile(
			artifactReference('https://example.test/r2.bin', 2),
		);
		await Promise.resolve();
		expect(firstWorker?.posted).toHaveLength(5);

		firstWorker?.emitError('worker crashed');
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(createdWorkers).toHaveLength(2);
		const secondWorker = createdWorkers[1];
		expect(secondWorker?.posted).toHaveLength(2);

		const [retryReq1, retryReq2] = secondWorker?.posted ?? [];
		secondWorker?.emitMessage({
			id: retryReq1?.id,
			ok: true,
			result: { binary: new Uint8Array([1, 2]).buffer },
		});
		secondWorker?.emitMessage({
			id: retryReq2?.id,
			ok: true,
			result: { binary: new Uint8Array([3, 4]).buffer },
		});

		expect(await retryRead1).toEqual({
			kind: 'complete',
			binary: new Uint8Array([1, 2]),
		});
		expect(await retryRead2).toEqual({
			kind: 'complete',
			binary: new Uint8Array([3, 4]),
		});

		// Write error preserves onReturnedBuffers
		const returned: ArrayBuffer[] = [];
		const chunkBuffer = new Uint8Array([5, 6]).buffer;
		const writePromise = writeBrowserArtifactFileChunks(
			artifactReference('https://example.test/w.bin', 2),
			[{ index: 0, bytes: new Uint8Array(chunkBuffer) }],
			{
				transfer: true,
				onReturnedBuffers: (buffers) => returned.push(...buffers),
			},
		);
		await Promise.resolve();
		const writeReq = secondWorker?.posted.at(-1);
		expect(writeReq?.operation).toBe('write');
		secondWorker?.emitMessage({
			id: writeReq?.id,
			ok: false,
			name: 'QuotaExceededError',
			message: 'OPFS file write: quota exceeded',
			returnedChunks: [chunkBuffer],
		});
		await expect(writePromise).rejects.toThrow(
			'OPFS file write: quota exceeded',
		);
		expect(returned).toEqual([chunkBuffer]);
		const again = inspectBrowserArtifactFile(
			artifactReference('https://example.test/a.bin', 4),
		);
		await Promise.resolve();
		const fresh = secondWorker?.posted.at(-1);
		expect(fresh?.id).not.toBe(writeReq?.id);
		secondWorker?.emitMessage({
			id: fresh?.id,
			ok: true,
			result: { missingIndexes: [], complete: true },
		});
		expect((await again).complete).toBe(true);
	} finally {
		globalThis.Worker = originalWorker;
		if (originalHardwareConcurrency !== undefined) {
			Object.defineProperty(
				navigator,
				'hardwareConcurrency',
				originalHardwareConcurrency,
			);
		}
	}
});
