import { browserArtifactStorageName } from '../domain/browserArtifactCacheStorageKey.ts';
export const browserArtifactOpfsDirectoryName = 'browser-artifacts';
export const browserArtifactMetadataDirectoryName = 'metadata';
export const browserArtifactAliasDirectoryName = 'aliases';
export const browserArtifactManifestDirectoryName = 'artifacts';

export function browserArtifactBinaryFileName(artifactKey: string) {
	return browserArtifactStorageName(artifactKey, '.bin');
}

export function browserArtifactCompletionFileName(artifactKey: string) {
	return browserArtifactStorageName(artifactKey, '.completion');
}
