import {
	BrowserWorkerFailure,
	observeBrowserWorkerFailure,
	retryBrowserWorkerRead,
} from '../application/scheduling/browserWorkerFailure.ts';
import { WeightedTaskScheduler } from '../application/scheduling/weightedTaskScheduler.ts';
import { browserArtifactFileOperationWeight } from '../domain/browserArtifactFileOperationWeight.ts';
import {
	type BrowserArtifactReference,
	browserArtifactKey,
} from '../domain/browserArtifactReference.ts';
import { browserArtifactRuntimeCapacity } from './browserArtifactRuntimeCapacity.ts';

type Artifact = Readonly<{ artifactKey: string; size: number }>;
type ArtifactChunk = Readonly<{ index: number; bytes: Uint8Array }>;
type Inspection = Readonly<{
	missingIndexes: readonly number[];
	complete: boolean;
}>;
type WorkerResult = Inspection | Readonly<{ binary: ArrayBuffer }> | null;

type Request =
	| Readonly<{ id: number; operation: 'inspect'; artifact: Artifact }>
	| Readonly<{ id: number; operation: 'read'; artifact: Artifact }>
	| Readonly<{
			id: number;
			operation: 'write';
			artifact: Artifact;
			chunks: readonly Readonly<{ index: number; bytes: ArrayBuffer }>[];
	  }>;

type Response =
	| Readonly<{
			id: number;
			ok: true;
			result: WorkerResult;
	  }>
	| Readonly<{
			id: number;
			ok: false;
			name: string;
			message: string;
			returnedChunks?: readonly ArrayBuffer[];
	  }>;

type PendingRequest = Readonly<{
	id: number;

	resolve(value: WorkerResult): void;
	reject(cause: Error): void;
	onReturnedBuffers?: (buffers: readonly ArrayBuffer[]) => void;
}>;

export type WriteBrowserArtifactFileChunksOptions = Readonly<{
	transfer?: boolean;
	onReturnedBuffers?: (buffers: readonly ArrayBuffer[]) => void;
}>;

let scheduler: WeightedTaskScheduler | null = null;
const workers: Worker[] = [];
const idleWorkers: Worker[] = [];
const activeRequests = new Map<Worker, PendingRequest>();
let nextId = 0;

export async function inspectBrowserArtifactFile(
	artifact: BrowserArtifactReference,
): Promise<Inspection> {
	const result = await retryBrowserWorkerRead(
		async () =>
			await request(
				{
					id: nextRequestId(),
					operation: 'inspect',
					artifact: artifactFileIdentity(artifact),
				},
				browserArtifactFileOperationWeight({ kind: 'inspect' }),
			),
	);
	if (!isInspection(result))
		throw new Error('Browser artifact OPFS inspection response is invalid');
	return result;
}

export async function readBrowserArtifactFile(
	artifact: BrowserArtifactReference,
): Promise<
	| Readonly<{ kind: 'partial'; missingIndexes: readonly number[] }>
	| Readonly<{ kind: 'complete'; binary: Uint8Array }>
> {
	const result = await retryBrowserWorkerRead(
		async () =>
			await request(
				{
					id: nextRequestId(),
					operation: 'read',
					artifact: artifactFileIdentity(artifact),
				},
				browserArtifactFileOperationWeight({
					kind: 'read',
					byteLength: artifact.size,
				}),
			),
	);
	if (isBinary(result))
		return { kind: 'complete', binary: new Uint8Array(result.binary) };
	if (isInspection(result) && !result.complete)
		return { kind: 'partial', missingIndexes: result.missingIndexes };
	throw new Error('Browser artifact OPFS read response is invalid');
}

export async function writeBrowserArtifactFileChunks(
	artifact: BrowserArtifactReference,
	chunks: readonly ArtifactChunk[],
	options?: WriteBrowserArtifactFileChunksOptions,
): Promise<void> {
	const weight = browserArtifactFileOperationWeight({
		kind: 'write',
		byteLength: chunks.reduce((sum, { bytes }) => sum + bytes.byteLength, 0),
	});
	const result = await artifactFileScheduler().schedule(weight, () => {
		const transferred = prepareWriteChunks(chunks, options?.transfer === true);
		return dispatch(
			{
				id: nextRequestId(),
				operation: 'write',
				artifact: artifactFileIdentity(artifact),
				chunks: transferred,
			},
			transferred.map((chunk) => chunk.bytes),
			options?.onReturnedBuffers,
		);
	});
	if (result !== null)
		throw new Error('Browser artifact OPFS write response is invalid');
}

export function prepareWriteChunks(
	chunks: readonly ArtifactChunk[],
	transfer: boolean,
): readonly Readonly<{ index: number; bytes: ArrayBuffer }>[] {
	if (!transfer)
		return chunks.map(({ index, bytes }) => ({
			index,
			bytes: Uint8Array.from(bytes).buffer,
		}));
	const transferredBuffers = new Set<ArrayBuffer>();
	return chunks.map(({ index, bytes }) => {
		const buffer = bytes.buffer;
		if (
			buffer instanceof ArrayBuffer &&
			bytes.byteOffset === 0 &&
			bytes.byteLength === buffer.byteLength &&
			!transferredBuffers.has(buffer)
		) {
			transferredBuffers.add(buffer);
			return { index, bytes: buffer };
		}
		return { index, bytes: Uint8Array.from(bytes).buffer };
	});
}

function request(operation: Request, weight: number): Promise<WorkerResult> {
	return artifactFileScheduler().schedule(weight, () =>
		dispatch(operation, []),
	);
}
function dispatch(
	operation: Request,
	transfer: Transferable[],
	onReturnedBuffers?: (buffers: readonly ArrayBuffer[]) => void,
): Promise<WorkerResult> {
	return new Promise<WorkerResult>((resolve, reject) => {
		const pending: PendingRequest = {
			id: operation.id,
			resolve,
			reject,
			...(onReturnedBuffers !== undefined ? { onReturnedBuffers } : {}),
		};
		const worker = takeWorker();
		activeRequests.set(worker, pending);
		try {
			worker.postMessage(operation, { transfer });
		} catch (cause) {
			removeFailedWorker(
				worker,
				new BrowserWorkerFailure(
					'Browser artifact file Worker request failed',
					{ cause },
				),
			);
		}
	});
}

function takeWorker(): Worker {
	const idle = idleWorkers.pop();
	if (idle !== undefined) return idle;
	if (workers.length >= browserArtifactRuntimeCapacity().fileParallelism)
		throw new Error('Browser artifact OPFS worker scheduler is inconsistent');
	const worker = createWorker();
	workers.push(worker);
	return worker;
}

function artifactFileScheduler(): WeightedTaskScheduler {
	if (scheduler !== null) return scheduler;
	const capacity = browserArtifactRuntimeCapacity();
	scheduler = new WeightedTaskScheduler(
		capacity.fileParallelism,
		capacity.maximumActiveBytes,
	);
	return scheduler;
}

function createWorker(): Worker {
	const worker = new Worker(
		new URL('./browserArtifactFile.worker.ts', import.meta.url),
		{ type: 'module' },
	);
	worker.addEventListener('message', (event: MessageEvent<Response>) => {
		const pending = activeRequests.get(worker);
		if (pending === undefined || pending.id !== event.data.id) return;
		activeRequests.delete(worker);
		if (event.data.ok) pending.resolve(event.data.result);
		else {
			if (event.data.returnedChunks !== undefined)
				pending.onReturnedBuffers?.(event.data.returnedChunks);
			pending.reject(
				event.data.name === 'Error'
					? new Error(event.data.message)
					: new DOMException(event.data.message, event.data.name),
			);
		}
		idleWorkers.push(worker);
	});
	observeBrowserWorkerFailure(
		worker,
		'Browser artifact file Worker',
		(failure) => removeFailedWorker(worker, failure),
	);
	return worker;
}

function removeFailedWorker(worker: Worker, failure: Error): void {
	const pending = activeRequests.get(worker);
	if (pending !== undefined) {
		activeRequests.delete(worker);
		pending.reject(failure);
	}
	const workerIndex = workers.indexOf(worker);
	if (workerIndex >= 0) workers.splice(workerIndex, 1);
	const idleWorkerIndex = idleWorkers.indexOf(worker);
	if (idleWorkerIndex >= 0) idleWorkers.splice(idleWorkerIndex, 1);
}

function nextRequestId(): number {
	const id = nextId;
	nextId += 1;
	return id;
}

function artifactFileIdentity(reference: BrowserArtifactReference): Artifact {
	return { artifactKey: browserArtifactKey(reference), size: reference.size };
}

function isInspection(value: WorkerResult): value is Inspection {
	return (
		typeof value === 'object' &&
		value !== null &&
		'missingIndexes' in value &&
		Array.isArray(value.missingIndexes) &&
		'complete' in value &&
		typeof value.complete === 'boolean'
	);
}

function isBinary(
	value: WorkerResult,
): value is Readonly<{ binary: ArrayBuffer }> {
	return (
		typeof value === 'object' &&
		value !== null &&
		'binary' in value &&
		value.binary instanceof ArrayBuffer
	);
}
