import type { AssetLoaderPorts } from '../../../src/application/assetLoaderPorts.ts';
import { browserArtifactChunkCount } from '../../../src/domain/browserArtifactCache.ts';
import type { BrowserArtifactReference } from '../../../src/domain/browserArtifactReference.ts';
import { browserArtifactResourceCapacity } from '../../../src/domain/browserArtifactResourceCapacity.ts';
import { contentAddressedArtifactChunkSize } from '../../../src/domain/contentAddressedArtifact.ts';

export function createStorage(): AssetLoaderPorts {
	const entries = new Map<
		string,
		Readonly<{ metadata: unknown; reference: BrowserArtifactReference }>
	>();
	const files = new Map<BrowserArtifactReference, Uint8Array>();
	return {
		cache: {
			inspect: async (alias) => {
				const entry = entries.get(alias);
				if (entry === undefined) return { kind: 'miss' };
				const binary = files.get(entry.reference);
				return binary === undefined
					? {
							kind: 'partial',
							...entry,
							missingIndexes: Array.from(
								{ length: browserArtifactChunkCount(entry.reference.size) },
								(_, i) => i,
							),
						}
					: { kind: 'complete', ...entry, binary };
			},
			initialize: async (alias, metadata, reference) => {
				entries.set(alias, { metadata, reference });
				return true;
			},
			removeAlias: async (alias) => {
				entries.delete(alias);
			},
			writeChunks: async (reference, chunks) => {
				const binary = files.get(reference) ?? new Uint8Array(reference.size);
				for (const chunk of chunks)
					binary.set(
						chunk.bytes,
						chunk.index * contentAddressedArtifactChunkSize,
					);
				files.set(reference, binary);
			},
			initializeMetadata: async () => {
				throw new Error('Binary assets require a reference');
			},
		},
		capacity: () =>
			browserArtifactResourceCapacity({
				hardwareConcurrency: 4,
				deviceMemoryGibibytes: undefined,
				platform: 'Linux',
			}),
		transfer: async () => {
			throw new Error(
				'Ordinary file downloads must not require a custom range endpoint',
			);
		},
		reportFailure: () => {},
	};
}
