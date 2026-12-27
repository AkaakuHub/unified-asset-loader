export function sharedInitialization<T>(
	initialize: () => Promise<T>,
): () => Promise<T> {
	let task: Promise<T> | undefined;
	return () => {
		task ??= initialize().catch((cause: unknown) => {
			task = undefined;
			throw cause;
		});
		return task;
	};
}
