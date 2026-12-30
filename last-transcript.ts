// The last final transcript this page handled (raw and as delivered), kept in memory for the Voice settings so a
// person can confirm dictionary suggestions from it. Cleared with the page; never sent anywhere.

export type LastTranscript = { readonly raw: string; readonly final: string };

let last: LastTranscript | undefined;

/** Remembers the last final transcript (raw and the text actually sent). */
export function rememberTranscript(raw: string, final: string): void {
	last = { raw, final };
}

/** The last final transcript of this page, if any. */
export function lastTranscript(): LastTranscript | undefined {
	return last;
}

/** Forgets it (tests, or the day a person resets). */
export function forgetTranscript(): void {
	last = undefined;
}
