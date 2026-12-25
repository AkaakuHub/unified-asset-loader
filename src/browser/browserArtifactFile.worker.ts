import { assertBrowserWorkerCrossOriginIsolated } from '../application/scheduling/browserWorkerFailure.ts';
import {
	browserArtifactChunkCount,
	browserArtifactChunkLength,
} from '../domain/browserArtifactCache.ts';
import { browserArtifactStorageNames } from '../domain/browserArtifactCacheStorageKey.ts';
import {
	clearTruncatedChunks,
	createBrowserArtifactFileCompletion,
	markBrowserArtifactFileChunksComplete,
	parseBrowserArtifactFileCompletion,
} from '../domain/browserArtifactFileCompletion.ts';
import { contentAddressedArtifactChunkSize } from '../domain/contentAddressedArtifact.ts';
import { unknownErrorMessage } from '../domain/unknownErrorMessage.ts';
import { browserArtifactOpfsDirectoryName } from './browserArtifactOpfs.ts';
import { trackBrowserOpfsUsage } from './browserOpfsUsage.ts';

assertBrowserWorkerCrossOriginIsolated('Browser artifact file Worker');

type Artifact = Readonly<{ artifactKey: string; size: number }>;
type ArtifactChunk = Readonly<{ index: number; bytes: ArrayBuffer }>;
type BrowserArtifactSyncAccessHandle = Readonly<{
	getSize(): number;
	read(buffer: ArrayBufferView, options?: { at: number }): number;
	write(buffer: ArrayBufferView, options?: { at: number }): number;
	truncate(newSize: number): void;
	flush(): void;
	close(): void;
}>;
type SyncAccessFileHandle = FileSystemFileHandle &
	Readonly<{
		createSyncAccessHandle(): Promise<BrowserArtifactSyncAccessHandle>;
	}>;

type Request =
	| Readonly<{ id: number; operation: 'inspect'; artifact: Artifact }>
	| Readonly<{ id: number; operation: 'read'; artifact: Artifact }>
	| Readonly<{
			id: number;
			operation: 'write';
			artifact: Artifact;
			chunks: readonly ArtifactChunk[];
	  }>;

type Inspection = Readonly<{
	missingIndexes: readonly number[];
	complete: boolean;
}>;
type WorkerResult = Inspection | Readonly<{ binary: ArrayBuffer }> | null;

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

let directoryPromise: Promise<FileSystemDirectoryHandle> | null = null;
const completedArtifactsLimit = 2048;
const completedArtifacts = new Set<string>();

function rememberCompletedArtifact(artifactKey: string): void {
	if (completedArtifacts.has(artifactKey)) return;
	if (completedArtifacts.size >= completedArtifactsLimit) {
		const oldest = completedArtifacts.values().next().value;
		if (oldest !== undefined) completedArtifacts.delete(oldest);
	}
	completedArtifacts.add(artifactKey);
}

self.addEventListener('message', (event: MessageEvent<Request>) => {
	void handleRequest(event.data).then(
		(result) => {
			const response: Response = { id: event.data.id, ok: true, result };
			if (result !== null && 'binary' in result) {
				const binary = result.binary;
				self.postMessage(response, { transfer: [binary] });
			} else self.postMessage(response);
		},
		(cause: unknown) => {
			const returnedChunks =
				event.data.operation === 'write'
					? event.data.chunks.map((chunk) => chunk.bytes)
					: undefined;
			const response: Response = {
				id: event.data.id,
				ok: false,
				name: cause instanceof Error ? cause.name : 'Error',
				message: `OPFS file ${event.data.operation}: ${unknownErrorMessage(cause)}`,
				...(returnedChunks !== undefined ? { returnedChunks } : {}),
			};
			if (returnedChunks !== undefined)
				self.postMessage(response, { transfer: [...returnedChunks] });
			else self.postMessage(response);
		},
	);
});

async function handleRequest(request: Request): Promise<WorkerResult> {
	if (request.operation === 'inspect') return await inspect(request.artifact);
	if (request.operation === 'read') return await read(request.artifact);
	if (request.operation === 'write') {
		await write(request.artifact, request.chunks);
		return null;
	}
	throw new Error('Browser artifact OPFS operation is invalid');
}

async function inspect(artifact: Artifact): Promise<Inspection> {
	return (await inspectFile(artifact)).inspection;
}

async function inspectFile(artifact: Artifact): Promise<
	Readonly<{
		inspection: Inspection;
		binaryFile: File | null;
	}>
> {
	const chunkCount = browserArtifactChunkCount(artifact.size);
	const directory = await openDirectory();
	const names = await browserArtifactStorageNames(artifact.artifactKey);
	const [binaryHandle, completionHandle] = await Promise.all([
		findFile(directory, names.binary),
		findFile(directory, names.completion),
	]);
	if (binaryHandle === null || completionHandle === null) {
		completedArtifacts.delete(artifact.artifactKey);
		return { inspection: missingAll(chunkCount), binaryFile: null };
	}
	const [binaryFile, completionFile] = await Promise.all([
		binaryHandle.getFile(),
		completionHandle.getFile(),
	]);
	let completion: ReturnType<typeof parseBrowserArtifactFileCompletion>;
	try {
		const bytes = new Uint8Array(await completionFile.arrayBuffer());
		clearTruncatedChunks(bytes, binaryFile.size, artifact.size);
		completion = parseBrowserArtifactFileCompletion(chunkCount, bytes);
	} catch {
		completedArtifacts.delete(artifact.artifactKey);
		return { inspection: missingAll(chunkCount), binaryFile: null };
	}
	if (completion.complete) rememberCompletedArtifact(artifact.artifactKey);
	else completedArtifacts.delete(artifact.artifactKey);
	return { inspection: completion, binaryFile };
}

async function read(artifact: Artifact): Promise<WorkerResult> {
	if (completedArtifacts.has(artifact.artifactKey)) {
		try {
			const directory = await openDirectory();
			const names = await browserArtifactStorageNames(artifact.artifactKey);
			const binaryHandle = await findFile(directory, names.binary);
			if (binaryHandle !== null) {
				const binaryFile = await binaryHandle.getFile();
				if (binaryFile.size === artifact.size) {
					const binary = await binaryFile.arrayBuffer();
					if (binary.byteLength === artifact.size) return { binary };
				}
			}
		} catch (cause) {
			if (!(cause instanceof DOMException && cause.name === 'NotFoundError'))
				throw cause;
		}
		completedArtifacts.delete(artifact.artifactKey);
	}
	const inspected = await inspectFile(artifact);
	if (!inspected.inspection.complete) return inspected.inspection;
	if (inspected.binaryFile === null)
		throw new Error('Browser artifact OPFS complete file is absent');
	if (inspected.binaryFile.size !== artifact.size)
		throw new Error('Browser artifact OPFS file length differs');
	const binary = await inspected.binaryFile.arrayBuffer();
	if (binary.byteLength !== artifact.size)
		throw new Error('Browser artifact OPFS file read was partial');
	return { binary };
}

async function write(
	artifact: Artifact,
	chunks: readonly ArtifactChunk[],
): Promise<void> {
	const chunkCount = browserArtifactChunkCount(artifact.size);
	const indexes = chunks.map(({ index }) => index);
	if (new Set(indexes).size !== indexes.length)
		throw new Error('Browser artifact OPFS chunk indexes are duplicated');
	for (const chunk of chunks) {
		if (
			!Number.isSafeInteger(chunk.index) ||
			chunk.index < 0 ||
			chunk.index >= chunkCount ||
			chunk.bytes.byteLength !==
				browserArtifactChunkLength(artifact.size, chunk.index)
		)
			throw new Error('Browser artifact OPFS chunk identity differs');
	}

	const { binary: binaryName, completion: completionName } =
		await browserArtifactStorageNames(artifact.artifactKey);
	let step = 'openDirectory';
	let completed = false;
	try {
		const directory = await openDirectory();
		step = 'usage.begin';
		await trackBrowserOpfsUsage(
			browserArtifactOpfsDirectoryName,
			directory,
			artifact.artifactKey,
			[`/${binaryName}`, `/${completionName}`],
			async (reportSize) => {
				step = 'getFileHandles';
				const [binaryHandle, completionHandle] = await Promise.all([
					directory.getFileHandle(binaryName, { create: true }),
					directory.getFileHandle(completionName, { create: true }),
				]);
				step = 'createSyncAccessHandles';
				const [binaryAccessResult, completionAccessResult] =
					await Promise.allSettled([
						createSyncAccessHandle(binaryHandle, 'asset'),
						createSyncAccessHandle(completionHandle, 'completion record'),
					]);
				if (binaryAccessResult.status === 'rejected') {
					if (completionAccessResult.status === 'fulfilled')
						completionAccessResult.value.close();
					throw binaryAccessResult.reason;
				}
				if (completionAccessResult.status === 'rejected') {
					binaryAccessResult.value.close();
					throw completionAccessResult.reason;
				}
				const binaryAccess = binaryAccessResult.value;
				const completionAccess = completionAccessResult.value;
				try {
					step = 'completion.getSize';
					const completion = createBrowserArtifactFileCompletion(chunkCount);
					const completionSize = completionAccess.getSize();
					step = 'bin.getSize';
					const binarySize = binaryAccess.getSize();
					if (
						completionSize === completion.byteLength &&
						binarySize > 0 &&
						binarySize <= artifact.size
					) {
						step = 'completion.read';
						const readBytes = completionAccess.read(completion);
						if (readBytes !== completion.byteLength)
							throw new Error(
								'Browser artifact OPFS completion read was partial',
							);
						if (clearTruncatedChunks(completion, binarySize, artifact.size)) {
							step = 'completion.invalidate';
							if (
								completionAccess.write(completion, { at: 0 }) !==
								completion.byteLength
							)
								throw new Error(
									'Browser artifact OPFS invalidation was partial',
								);
							completionAccess.flush();
						}
					} else {
						if (completionSize > 0) {
							step = 'completion.truncate';
							completionAccess.truncate(0);
						}
						if (binarySize > 0) {
							step = 'bin.truncate';
							binaryAccess.truncate(0);
						}
					}
					for (const chunk of chunks) {
						const bytes = new Uint8Array(chunk.bytes);
						step = `bin.write[${chunk.index},${bytes.byteLength}B]`;
						const written = binaryAccess.write(bytes, {
							at: chunk.index * contentAddressedArtifactChunkSize,
						});
						if (written !== bytes.byteLength)
							throw new Error('Browser artifact OPFS chunk write was partial');
					}
					markBrowserArtifactFileChunksComplete(
						chunkCount,
						completion,
						indexes,
					);
					step = 'completion.write';
					const completionWritten = completionAccess.write(completion, {
						at: 0,
					});
					if (completionWritten !== completion.byteLength)
						throw new Error(
							'Browser artifact OPFS completion write was partial',
						);
					completed = parseBrowserArtifactFileCompletion(
						chunkCount,
						completion,
					).complete;
					reportSize(`/${binaryName}`, binaryAccess.getSize());
					reportSize(`/${completionName}`, completionAccess.getSize());
					step = 'close';
				} finally {
					try {
						completionAccess?.close();
					} finally {
						binaryAccess.close();
					}
				}
				step = 'usage.commit';
			},
		);
		if (completed) rememberCompletedArtifact(artifact.artifactKey);
		else completedArtifacts.delete(artifact.artifactKey);
	} catch (cause) {
		const name =
			cause instanceof Error || cause instanceof DOMException
				? cause.name
				: 'Error';
		const detail = `step=${step} exception=${name} binName=${binaryName.length}B completionName=${completionName.length}B size=${artifact.size}B chunks=${chunks.length}`;
		throw Object.assign(
			new Error(`${detail} ${unknownErrorMessage(cause)}`, { cause }),
			{ name },
		);
	}
}

async function createSyncAccessHandle(
	handle: FileSystemFileHandle,
	label: string,
): Promise<BrowserArtifactSyncAccessHandle> {
	if (!supportsSyncAccess(handle))
		throw new Error('Browser artifact OPFS sync access is unavailable');
	try {
		return await handle.createSyncAccessHandle();
	} catch (cause) {
		throw Object.assign(
			new Error(
				`createSyncAccessHandle (${label}): ${unknownErrorMessage(cause)}`,
				{
					cause,
				},
			),
			{ name: cause instanceof Error ? cause.name : 'Error' },
		);
	}
}

function supportsSyncAccess(
	handle: FileSystemFileHandle,
): handle is SyncAccessFileHandle {
	return (
		'createSyncAccessHandle' in handle &&
		typeof handle.createSyncAccessHandle === 'function'
	);
}

function missingAll(chunkCount: number): Inspection {
	return {
		missingIndexes: Array.from({ length: chunkCount }, (_, index) => index),
		complete: chunkCount === 0,
	};
}

async function openDirectory(): Promise<FileSystemDirectoryHandle> {
	if (directoryPromise !== null) return directoryPromise;
	directoryPromise = navigator.storage.getDirectory().then((root) =>
		root.getDirectoryHandle(browserArtifactOpfsDirectoryName, {
			create: true,
		}),
	);
	return directoryPromise;
}

async function findFile(
	directory: FileSystemDirectoryHandle,
	name: string,
): Promise<FileSystemFileHandle | null> {
	try {
		return await directory.getFileHandle(name);
	} catch (cause) {
		if (cause instanceof DOMException && cause.name === 'NotFoundError')
			return null;
		throw cause;
	}
}
