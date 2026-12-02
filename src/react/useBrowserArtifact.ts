import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	BrowserArtifactCollection,
	type BrowserArtifactRequest,
	type BrowserArtifactRetention,
} from '../application/browserArtifactCollection.ts';
import {
	type BrowserArtifactCollectionEntry,
	createBrowserArtifactCollectionEntries,
} from '../domain/browserArtifactCollectionState.ts';

export function useBrowserArtifacts<Loaded>(input: {
	enabled: boolean;
	requests: readonly BrowserArtifactRequest<Loaded>[];
	abortSignal?: AbortSignal;
	abortOnFailure?: boolean;
	retainLoaded?: BrowserArtifactRetention;
	onLoadFailure?(cause: unknown): void;
}): Readonly<{
	loads: ReadonlyMap<string, BrowserArtifactCollectionEntry<Loaded>>;
	retry: () => void;
}> {
	const [retryKey, setRetryKey] = useState(0);
	const { enabled, abortSignal, abortOnFailure, retainLoaded } = input;
	const scope = useMemo(
		() => ({ enabled, abortSignal, abortOnFailure, retainLoaded, retryKey }),
		[enabled, abortSignal, abortOnFailure, retainLoaded, retryKey],
	);
	const requestIdentities = input.requests.map(({ identity }) => identity);
	if (new Set(requestIdentities).size !== requestIdentities.length)
		throw new Error('Browser artifact request identity is duplicated');
	const requestSetIdentity = JSON.stringify(requestIdentities);
	const requestsRef = useRef(input.requests);
	requestsRef.current = input.requests;
	const onLoadFailureRef = useRef(input.onLoadFailure);
	onLoadFailureRef.current = input.onLoadFailure;
	const collectionRef = useRef<{
		scope: typeof scope;
		collection: BrowserArtifactCollection<Loaded>;
		update(
			setIdentity: string,
			requests: readonly BrowserArtifactRequest<Loaded>[],
		): void;
	} | null>(null);
	const [state, setState] = useState<{
		scope: typeof scope;
		requestSetIdentity: string;
		loads: ReadonlyMap<string, BrowserArtifactCollectionEntry<Loaded>>;
	} | null>(null);

	useEffect(() => {
		if (!scope.enabled) {
			setState(null);
			return;
		}
		let currentSet = '';
		const collection = new BrowserArtifactCollection<Loaded>({
			...(scope.abortSignal === undefined
				? {}
				: { abortSignal: scope.abortSignal }),
			...(scope.abortOnFailure === undefined
				? {}
				: { abortOnFailure: scope.abortOnFailure }),
			...(scope.retainLoaded === undefined
				? {}
				: { retainLoaded: scope.retainLoaded }),
			onUpdate: (loads) =>
				setState({ scope, requestSetIdentity: currentSet, loads }),
			onLoadFailure: (cause) => onLoadFailureRef.current?.(cause),
		});
		const managed = {
			scope,
			collection,
			update: (
				nextSet: string,
				requests: readonly BrowserArtifactRequest<Loaded>[],
			) => {
				currentSet = nextSet;
				collection.update(requests);
			},
		};
		collectionRef.current = managed;
		return () => {
			collectionRef.current = null;
			collection.close();
		};
	}, [scope]);
	useEffect(() => {
		const managed = collectionRef.current;
		if (managed?.scope === scope)
			managed.update(requestSetIdentity, requestsRef.current);
	}, [scope, requestSetIdentity]);

	const retry = useCallback(() => setRetryKey((current) => current + 1), []);
	const current = collectionRef.current;
	return {
		loads:
			state?.scope === scope && state.requestSetIdentity === requestSetIdentity
				? state.loads
				: current?.scope === scope
					? current.collection.preview(requestIdentities)
					: createBrowserArtifactCollectionEntries(requestIdentities),
		retry,
	};
}

export function useBrowserArtifact<Loaded>(input: {
	enabled: boolean;
	identity: string;
	load: BrowserArtifactRequest<Loaded>['load'];
}): BrowserArtifactCollectionEntry<Loaded> & Readonly<{ retry: () => void }> {
	const collection = useBrowserArtifacts({
		enabled: input.enabled,
		requests: [{ identity: input.identity, load: input.load }],
	});
	const load = collection.loads.get(input.identity);
	if (load === undefined)
		throw new Error('Browser artifact collection entry is absent');
	return { ...load, retry: collection.retry };
}
