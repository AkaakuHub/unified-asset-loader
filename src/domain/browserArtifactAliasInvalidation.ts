export type BrowserArtifactAliasInvalidation = Readonly<{
	isInvalidated(alias: string): boolean;
	run(aliases: readonly string[], remove: () => Promise<void>): Promise<void>;
	runPrefixes(
		prefixes: readonly string[],
		remove: () => Promise<void>,
	): Promise<void>;
}>;

export function createBrowserArtifactAliasInvalidation(): BrowserArtifactAliasInvalidation {
	const invalidatedAliases = new Map<string, number>();
	const invalidatedPrefixes = new Map<string, number>();

	return {
		isInvalidated: (alias) => {
			if (invalidatedAliases.has(alias)) return true;
			for (const prefix of invalidatedPrefixes.keys()) {
				if (alias.startsWith(prefix)) return true;
			}
			return false;
		},
		run: async (aliases, remove) => {
			for (const alias of aliases)
				invalidatedAliases.set(alias, (invalidatedAliases.get(alias) ?? 0) + 1);
			try {
				await remove();
			} finally {
				for (const alias of aliases) {
					const count = invalidatedAliases.get(alias);
					if (count === undefined || count === 1)
						invalidatedAliases.delete(alias);
					else invalidatedAliases.set(alias, count - 1);
				}
			}
		},
		runPrefixes: async (prefixes, remove) => {
			for (const prefix of prefixes)
				invalidatedPrefixes.set(
					prefix,
					(invalidatedPrefixes.get(prefix) ?? 0) + 1,
				);
			try {
				await remove();
			} finally {
				for (const prefix of prefixes) {
					const count = invalidatedPrefixes.get(prefix);
					if (count === undefined || count === 1)
						invalidatedPrefixes.delete(prefix);
					else invalidatedPrefixes.set(prefix, count - 1);
				}
			}
		},
	};
}
