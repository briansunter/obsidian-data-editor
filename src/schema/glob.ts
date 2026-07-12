export interface GlobMatcher {
	test(value: string): boolean;
}

type GlobToken =
	| { kind: "literal"; value: string }
	| { kind: "segment-star" }
	| { kind: "globstar" }
	| { kind: "globstar-directories" };

const NORMAL_STATE = 0;
const DIRECTORY_STATE = 1;

/**
 * Compile the deliberately small Mapping glob language into a matcher.
 *
 * `*` matches zero or more characters in one path segment. `**` matches zero or
 * more characters across segments. A double-star followed by a slash is
 * special: it matches zero or more complete directory segments, so a pattern
 * such as `**` + `/*.json` also matches `file.json`.
 * Every other character, including `?`, is literal.
 *
 * The historical function name is retained for callers, but the returned
 * matcher uses bounded NFA state simulation rather than a backtracking RegExp.
 */
export function globToRegex(glob: string): GlobMatcher {
	const tokens = tokenizeGlob(glob);
	return {
		test(value: string): boolean {
			return matchTokens(tokens, value);
		},
	};
}

function tokenizeGlob(glob: string): GlobToken[] {
	const tokens: GlobToken[] = [];
	for (let index = 0; index < glob.length; index += 1) {
		const character = glob[index];
		if (character === "*" && glob[index + 1] === "*") {
			index += 1;
			if (glob[index + 1] === "/") {
				tokens.push({ kind: "globstar-directories" });
				index += 1;
			} else {
				tokens.push({ kind: "globstar" });
			}
			continue;
		}

		if (character === "*") {
			tokens.push({ kind: "segment-star" });
		} else {
			tokens.push({ kind: "literal", value: character ?? "" });
		}
	}
	return tokens;
}

/**
 * Simulate the glob as a small nondeterministic automaton. The active state set
 * is bounded by the number of pattern tokens, so ambiguous wildcard sequences
 * cannot cause exponential backtracking.
 */
function matchTokens(tokens: GlobToken[], value: string): boolean {
	let activeStates = new Set<number>();
	addNormalState(activeStates, 0, tokens);

	for (let inputIndex = 0; inputIndex < value.length; inputIndex += 1) {
		const character = value[inputIndex] ?? "";
		const nextStates = new Set<number>();

		for (const state of activeStates) {
			const tokenIndex = Math.floor(state / 2);
			const stateKind = state % 2;
			const token = tokens[tokenIndex];
			if (!token) continue;

			switch (token.kind) {
				case "literal":
					if (stateKind === NORMAL_STATE && character === token.value) {
						addNormalState(nextStates, tokenIndex + 1, tokens);
					}
					break;
				case "segment-star":
					if (stateKind === NORMAL_STATE && character !== "/") {
						addNormalState(nextStates, tokenIndex, tokens);
					}
					break;
				case "globstar":
					if (stateKind === NORMAL_STATE) {
						addNormalState(nextStates, tokenIndex, tokens);
					}
					break;
				case "globstar-directories":
					if (stateKind === NORMAL_STATE && character !== "/") {
						nextStates.add(encodeState(tokenIndex, DIRECTORY_STATE));
					} else if (stateKind === DIRECTORY_STATE) {
						if (character === "/") {
							addNormalState(nextStates, tokenIndex, tokens);
						} else {
							nextStates.add(encodeState(tokenIndex, DIRECTORY_STATE));
						}
					}
					break;
			}
		}

		if (nextStates.size === 0) return false;
		activeStates = nextStates;
	}

	return activeStates.has(encodeState(tokens.length, NORMAL_STATE));
}

/** Add a token-boundary state and all forward zero-width wildcard states. */
function addNormalState(states: Set<number>, tokenIndex: number, tokens: GlobToken[]): void {
	for (let index = tokenIndex; index <= tokens.length; index += 1) {
		const state = encodeState(index, NORMAL_STATE);
		if (states.has(state)) return;
		states.add(state);

		const token = tokens[index];
		if (
			token?.kind !== "segment-star"
			&& token?.kind !== "globstar"
			&& token?.kind !== "globstar-directories"
		) {
			return;
		}
	}
}

function encodeState(tokenIndex: number, stateKind: number): number {
	return tokenIndex * 2 + stateKind;
}
