import {
	type BrowserArtifactCollectionEntry,
	createBrowserArtifactCollectionEntries,
	reduceBrowserArtifactCollection,
} from '../domain/browserArtifactCollectionState.ts';
import type { ContentArtifactLoadProgress } from '../domain/contentArtifactLoadProgress.ts';
import { unknownErrorMessage } from '../domain/unknownErrorMessage.ts';

export type BrowserArtifactRequest<Loaded> = Readonly<{
	identity: string;
	load: (
		signal: AbortSignal,
		reportProgress: (progress: ContentArtifactLoadProgress) => void,
		reportCacheWriteFailure: (message: string) => void,
	) => Promise<Loaded | null>;
}>;

export type BrowserArtifactRetention = boolean | 'active';

type Entries<Loaded> = ReadonlyMap<
	string,
	BrowserArtifactCollectionEntry<Loaded>
>;
type Event<Loaded> = Parameters<
	typeof reduceBrowserArtifactCollection<Loaded>
>[1];

export class BrowserArtifactCollection<Loaded> {
	#entries: Entries<Loaded> = new Map();
	#completed = new Map<string, BrowserArtifactCollectionEntry<Loaded>>();
	#running = new Map<string, AbortController>();
	#closed = false;

	constructor(
		private readonly options: Readonly<{
			retainLoaded?: BrowserArtifactRetention;
			abortOnFailure?: boolean;
			abortSignal?: AbortSignal;
			onUpdate(entries: Entries<Loaded>): void;
			onLoadFailure(cause: unknown): void;
		}>,
	) {
		options.abortSignal?.addEventListener('abort', this.#abortFromParent, {
			once: true,
		});
	}

	preview(identities: readonly string[]): Entries<Loaded> {
		const active = this.options.retainLoaded === 'active';
		const entries = new Map(
			createBrowserArtifactCollectionEntries(
				identities,
				active ? this.#entries : this.#completed,
			),
		);
		if (active) {
			for (const identity of identities) {
				const entry = this.#entries.get(identity);
				if (this.#running.has(identity) && entry !== undefined)
					entries.set(identity, entry);
			}
		}
		return entries;
	}

	update(requests: readonly BrowserArtifactRequest<Loaded>[]): void {
		if (this.#closed) return;
		const requested = new Set(requests.map(({ identity }) => identity));
		for (const [identity, job] of this.#running) {
			if (this.options.retainLoaded === 'active' && requested.has(identity))
				continue;
			this.#cancel(identity, job);
		}
		this.#entries = this.preview([...requested]);
		this.options.onUpdate(this.#entries);
		if (this.options.abortSignal?.aborted) {
			this.#abortFromParent();
			return;
		}
		const jobs = requests.flatMap((request) => {
			if (
				this.#running.has(request.identity) ||
				this.#entries.get(request.identity)?.value != null
			)
				return [];
			const job = new AbortController();
			this.#running.set(request.identity, job);
			return [{ request, job }];
		});
		for (const { request, job } of jobs) void this.#load(request, job);
	}

	close(): void {
		this.#closed = true;
		this.options.abortSignal?.removeEventListener(
			'abort',
			this.#abortFromParent,
		);
		this.#cancelAll();
		this.#completed.clear();
		this.#entries = new Map();
	}

	async #load(
		{ identity, load }: BrowserArtifactRequest<Loaded>,
		job: AbortController,
	) {
		const current = () => this.#running.get(identity) === job;
		if (!current()) return;
		try {
			const value = await load(
				job.signal,
				(progress) => {
					if (current()) this.#apply({ type: 'progress', identity, progress });
				},
				(message) => {
					if (current())
						this.#apply({ type: 'cache-write-failed', identity, message });
				},
			);
			if (!current()) return;
			this.#running.delete(identity);
			this.#apply({ type: 'completed', identity, value });
			const entry = this.#entries.get(identity);
			if (
				this.options.retainLoaded === true &&
				value !== null &&
				entry !== undefined
			)
				this.#completed.set(identity, entry);
		} catch (cause: unknown) {
			if (!current()) return;
			this.#running.delete(identity);
			const message = unknownErrorMessage(cause);
			this.#apply({ type: 'failed', identity, message });
			if (this.options.abortOnFailure) {
				this.#cancelAll(cause);
				this.#apply({
					type: 'fail-pending',
					message: `Browser artifact collection was aborted after ${identity} failed: ${message}`,
				});
			}
			this.options.onLoadFailure(cause);
		}
	}

	#abortFromParent = () => {
		this.#cancelAll(this.options.abortSignal?.reason);
		this.#apply({
			type: 'fail-pending',
			message: 'Browser artifact collection load was aborted',
		});
	};

	#cancelAll(reason?: unknown) {
		for (const [identity, job] of this.#running)
			this.#cancel(identity, job, reason);
	}

	#cancel(identity: string, job: AbortController, reason?: unknown) {
		this.#running.delete(identity);
		job.abort(reason);
	}

	#apply(event: Event<Loaded>) {
		this.#entries = reduceBrowserArtifactCollection(this.#entries, event);
		this.options.onUpdate(this.#entries);
	}
}
