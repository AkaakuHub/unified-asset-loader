import { expect, test } from 'bun:test';
import {
	deleteBrowserArtifactMetadataAliases,
	readBrowserArtifactMetadata,
	writeBrowserArtifactManifest,
} from '../../src/browser/browserArtifactMetadata.ts';
import type { BrowserArtifactMetadataRequest } from '../../src/browser/browserArtifactMetadataProtocol.ts';
import { browserArtifactKey } from '../../src/domain/browserArtifactReference.ts';

test('shares pending metadata reads, keeps committed manifests and discards invalidated reads', async () => {
	const messages: BrowserArtifactMetadataRequest[] = [];
	const events = new EventTarget();
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
	Object.defineProperty(globalThis, 'Worker', {
		configurable: true,
		value: class {
			addEventListener = events.addEventListener.bind(events);
			postMessage(request: BrowserArtifactMetadataRequest) {
				messages.push(request);
			}
		},
	});
	const reply = (index: number, result: unknown) => {
		const request = messages[index];
		if (!request) throw Error();
		events.dispatchEvent(
			new MessageEvent('message', {
				data: { id: request.id, ok: true, result },
			}),
		);
	};
	const alias = 'test-image';
	const reference = { assetPath: alias, size: 4, checksum: alias, url: null };
	const artifact = {
		artifactKey: browserArtifactKey(reference),
		reference,
		storage: 'opfs' as const,
		lastAccessedAt: 1,
	};
	const entry = {
		alias: {
			alias,
			metadata: 42,
			artifactKey: artifact.artifactKey,
			lastAccessedAt: 1,
		},
		artifact,
	};
	try {
		const first = readBrowserArtifactMetadata(alias);
		const second = readBrowserArtifactMetadata(alias);
		expect(messages).toHaveLength(1);
		const write = writeBrowserArtifactManifest({
			alias,
			metadata: 42,
			artifact,
		});
		reply(0, null);
		reply(1, entry);
		await write;
		expect(await Promise.all([first, second])).toEqual([null, null]);
		const saved = readBrowserArtifactMetadata(alias);
		expect(messages).toHaveLength(2);
		expect((await saved)?.alias.metadata).toBe(42);
		const deletion = deleteBrowserArtifactMetadataAliases({
			aliases: [alias],
			protectedArtifactKeys: [],
		});
		reply(2, { removedArtifactKeys: [] });
		await deletion;
		const afterDelete = readBrowserArtifactMetadata(alias);
		expect(messages).toHaveLength(4);
		reply(3, null);
		expect(await afterDelete).toBeNull();
	} finally {
		if (previous) Object.defineProperty(globalThis, 'Worker', previous);
		else Reflect.deleteProperty(globalThis, 'Worker');
	}
});
