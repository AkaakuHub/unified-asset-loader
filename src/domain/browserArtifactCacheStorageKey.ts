// WebKitのOPFSでは拡張子を含むファイル名を255バイト以内に収める。
export const maximumOpfsFileNameBytes = 255;

export async function browserArtifactStorageName(
	key: string,
	suffix: '.bin' | '.completion' | '.json',
): Promise<string> {
	if (!key.length) throw new Error('Browser artifact storage key is empty');
	const encoded = encodeURIComponent(key);
	if (encoded.length + suffix.length <= maximumOpfsFileNameBytes)
		return encoded + suffix;
	const digest = await crypto.subtle.digest(
		'SHA-384',
		new TextEncoder().encode(key),
	);
	const compact = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('');
	return `$${compact}${suffix}`;
}

export function browserArtifactAliasStorageKey(alias: string) {
	return browserArtifactStorageName(alias, '.json');
}
