type BrowserArtifactFileOperation =
	| Readonly<{ kind: 'inspect' }>
	| Readonly<{ kind: 'read' | 'write'; byteLength: number }>;

export function browserArtifactFileOperationWeight(
	operation: BrowserArtifactFileOperation,
): number {
	if (operation.kind === 'inspect') return 1;
	if (!Number.isSafeInteger(operation.byteLength) || operation.byteLength < 0)
		throw new Error('Browser artifact file operation byte length is invalid');
	return Math.max(1, operation.byteLength);
}
