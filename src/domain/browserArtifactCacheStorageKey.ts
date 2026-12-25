// WebKitのOPFSでは拡張子を含むファイル名を255バイト以内に収める。
const maximumOpfsFileNameBytes = 255;
const suffix = {
	binary: '.bin',
	completion: '.completion',
	manifest: '.json',
} as const;
const encoder = new TextEncoder();
const longestSuffix = Math.max(
	...Object.values(suffix).map((value) => encoder.encode(value).length),
);
const stemLimit = maximumOpfsFileNameBytes - longestSuffix;
export const maximumMetadataFileNameBytes = stemLimit + suffix.manifest.length;
const storageStemCacheLimit = 512;
const storageStemCache = new Map<string, string>();

async function storageStem(key: string) {
	if (!key.length) throw new Error('Browser artifact storage key is empty');
	if (key.length <= stemLimit) {
		const encoded = encodeURIComponent(key);
		if (encoded.length <= stemLimit) return encoded;
	}
	const cached = storageStemCache.get(key);
	if (cached !== undefined) return cached;
	const digest = await crypto.subtle.digest('SHA-384', encoder.encode(key));
	const compact = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('');
	if (compact.length + 1 > stemLimit)
		throw new Error('OPFS file suffix exceeds the name budget');
	const stem = `$${compact}`;
	if (storageStemCache.size >= storageStemCacheLimit) {
		const oldest = storageStemCache.keys().next().value;
		if (oldest !== undefined) storageStemCache.delete(oldest);
	}
	storageStemCache.set(key, stem);
	return stem;
}

export async function browserArtifactStorageNames(key: string) {
	const stem = await storageStem(key);
	return {
		binary: stem + suffix.binary,
		completion: stem + suffix.completion,
		manifest: stem + suffix.manifest,
	};
}

export async function browserArtifactAliasStorageKey(alias: string) {
	return (await storageStem(alias)) + suffix.manifest;
}
