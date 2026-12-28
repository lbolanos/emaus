/**
 * Runs of characters outside WinAnsi, the only ones the standard PDF fonts have:
 * emojis, arrows… A single one makes jsPDF garble the whole string it is in.
 */
export const SYMBOL_RUN = /([^\s -~\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]+)/gu;

/** Leaves only what those fonts can write: arrows are spelled out and other symbols dropped. */
export function toPdfText(text: string): string {
	return text.replace(/→/g, '->').replace(SYMBOL_RUN, '');
}
