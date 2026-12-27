import { expect, test } from 'bun:test';
import { fetchMissingContentAddressedArtifactChunks as transfer } from '../../src/browser/contentAddressedArtifactRange.ts';
import { contentAddressedArtifactChunkSize as size } from '../../src/domain/contentAddressedArtifact.ts';
import { ContentAddressedArtifactRangeResponseError } from '../../src/domain/contentAddressedArtifactRangeError.ts';

const reference = {
	sha256: 'a'.repeat(64),
	size: size + 1,
	url: 'https://example.invalid/asset',
};
const request = {
	reference,
	signal: new AbortController().signal,
	parallelism: 1,
	report: () => {},
};

test('全体応答は本文を読み込まずに破棄する', async () => {
	const original = globalThis.fetch;
	let cancelled = false;
	const body = new ReadableStream(
		{
			pull(controller) {
				controller.close();
			},
			cancel() {
				cancelled = true;
			},
		},
		{ highWaterMark: 0 },
	);
	globalThis.fetch = Object.assign(async () => new Response(body), {
		preconnect: original.preconnect,
	});
	try {
		await expect(
			transfer({ ...request, missingIndexes: [1], write: async () => {} }),
		).rejects.toBeInstanceOf(ContentAddressedArtifactRangeResponseError);
		expect(cancelled).toBe(true);
	} finally {
		globalThis.fetch = original;
	}
});

test('保存失敗で次の範囲の先読みを中止する', async () => {
	const original = globalThis.fetch;
	let cancelled = false;
	let calls = 0;
	const failure = new Error();
	globalThis.fetch = Object.assign(
		async (_: RequestInfo | URL, init?: RequestInit) => {
			if (++calls === 1)
				return new Response(new Uint8Array(size), {
					status: 206,
					headers: {
						etag: `"${reference.sha256}"`,
						'content-range': `bytes 0-${size - 1}/${size + 1}`,
					},
				});
			return new Promise<Response>((_, reject) =>
				init?.signal?.addEventListener(
					'abort',
					() => {
						cancelled = true;
						reject(failure);
					},
					{ once: true },
				),
			);
		},
		{ preconnect: original.preconnect },
	);
	try {
		await expect(
			transfer({
				...request,
				missingIndexes: [0, 1],
				write: async () => {
					throw failure;
				},
			}),
		).rejects.toBe(failure);
		expect(calls).toBe(2);
		expect(cancelled).toBe(true);
	} finally {
		globalThis.fetch = original;
	}
});
