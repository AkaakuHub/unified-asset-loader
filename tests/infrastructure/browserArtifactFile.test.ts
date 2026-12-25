import { expect, test } from 'bun:test';
import { prepareWriteChunks } from '../../src/browser/browserArtifactFile.ts';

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
