import { expect, test } from 'bun:test';
import { sharedInitialization } from '../../src/application/scheduling/sharedInitialization.ts';

test('初期化の失敗を共有し、次回の成功を保持する', async () => {
	let calls = 0;
	const error = new Error();
	const load = sharedInitialization(async () => {
		if (++calls === 1) throw error;
		return {};
	});
	const first = load();
	expect(load()).toBe(first);
	await expect(first).rejects.toBe(error);
	const second = await load();
	expect(await load()).toBe(second);
	expect(calls).toBe(2);
});
