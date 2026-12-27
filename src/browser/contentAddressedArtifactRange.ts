import {
	ArtifactResponseSizeError,
	readArtifactResponseBinary,
} from '../application/readArtifactResponseBinary.ts';
import type { ContentAddressedArtifactReference } from '../domain/contentAddressedArtifact.ts';
import {
	contentAddressedArtifactChunkRanges,
	contentAddressedArtifactRangeMaxAttempts,
	validateContentAddressedArtifactRange,
} from '../domain/contentAddressedArtifactRange.ts';
import { ContentAddressedArtifactRangeResponseError } from '../domain/contentAddressedArtifactRangeError.ts';

type DownloadedArtifactChunk = Readonly<{
	index: number;
	bytes: Uint8Array;
}>;

export async function fetchMissingContentAddressedArtifactChunks(input: {
	reference: ContentAddressedArtifactReference;
	missingIndexes: readonly number[];
	parallelism: number;
	signal: AbortSignal;
	write(
		chunks: readonly DownloadedArtifactChunk[],
		options?: Readonly<{ transfer?: boolean }>,
	): Promise<void>;
	report(
		progress: Readonly<{
			networkReceivedBytes: number;
			savedBytes: number;
		}>,
	): void;
}): Promise<void> {
	const ranges = contentAddressedArtifactChunkRanges(
		input.reference,
		input.missingIndexes,
	);
	if (!Number.isSafeInteger(input.parallelism) || input.parallelism < 1)
		throw new Error('Artifact range parallelism must be a positive integer');
	let networkReceivedBytes = 0;
	let savedBytes = 0;
	const controller = new AbortController();
	const signal = AbortSignal.any([input.signal, controller.signal]);
	function start(offset: number) {
		return fetchBatch(ranges.slice(offset, offset + input.parallelism), {
			reference: input.reference,
			signal,
		}).then(
			(chunks) => ({ chunks }),
			(error: unknown) => {
				controller.abort(error);
				return { error };
			},
		);
	}
	if (!ranges.length) return;
	let pendingBatch = start(0);
	try {
		for (let offset = 0; offset < ranges.length; offset += input.parallelism) {
			const result = await pendingBatch;
			if ('error' in result) throw result.error;
			signal.throwIfAborted();
			const batch = result.chunks;
			const nextOffset = offset + input.parallelism;
			if (nextOffset < ranges.length) pendingBatch = start(nextOffset);
			const batchBytes = batch.reduce(
				(sum, { bytes }) => sum + bytes.byteLength,
				0,
			);
			networkReceivedBytes += batchBytes;
			input.report({ networkReceivedBytes, savedBytes });
			await input.write(batch, { transfer: true });
			savedBytes += batchBytes;
			input.report({ networkReceivedBytes, savedBytes });
		}
	} catch (error) {
		controller.abort(error);
		throw error;
	}
}

function fetchBatch(
	ranges: ReturnType<typeof contentAddressedArtifactChunkRanges>,
	input: Pick<
		Parameters<typeof fetchMissingContentAddressedArtifactChunks>[0],
		'reference' | 'signal'
	>,
): Promise<readonly DownloadedArtifactChunk[]> {
	return Promise.all(
		ranges.map(async (range) => ({
			index: range.index,
			bytes: await fetchContentAddressedArtifactChunk({
				reference: input.reference,
				range,
				signal: input.signal,
			}),
		})),
	);
}

async function fetchContentAddressedArtifactChunk(input: {
	reference: ContentAddressedArtifactReference;
	range: Readonly<{ index: number; start: number; endExclusive: number }>;
	signal: AbortSignal;
}): Promise<Uint8Array> {
	let lastError: unknown;
	for (
		let attempt = 1;
		attempt <= contentAddressedArtifactRangeMaxAttempts;
		attempt += 1
	) {
		try {
			input.signal.throwIfAborted();
			const response = await fetch(input.reference.url, {
				headers: {
					'If-Range': `"${input.reference.sha256}"`,
					Range: `bytes=${String(input.range.start)}-${String(input.range.endExclusive - 1)}`,
				},
				signal: input.signal,
			});
			const length = input.range.endExclusive - input.range.start;
			const validate = (received: number) =>
				validateContentAddressedArtifactRange(
					input.reference,
					input.range,
					response.status,
					response.headers,
					received,
				);
			const declared = response.headers.get('content-length');
			if (
				response.status !== 206 ||
				(declared !== null && declared !== String(length))
			) {
				await response.body?.cancel().catch(() => undefined);
				validate(0);
			}
			try {
				const bytes = await readArtifactResponseBinary(
					response,
					length,
					undefined,
				);
				validate(bytes.byteLength);
				return bytes;
			} catch (cause) {
				if (cause instanceof ArtifactResponseSizeError)
					validate(cause.receivedBytes);
				throw cause;
			}
		} catch (cause) {
			if (input.signal.aborted) throw cause;
			lastError = cause;
			if (
				cause instanceof ContentAddressedArtifactRangeResponseError &&
				!cause.retryable
			)
				break;
		}
	}
	throw lastError;
}
