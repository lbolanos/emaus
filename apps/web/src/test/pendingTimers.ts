/**
 * A browser drops a page's timers when the page goes away. Node keeps them, so
 * one left behind by a component can read `document` after the test environment
 * is gone, and Vitest fails the whole run for it. setup.ts tracks the timers of
 * each file and cancels them when the file ends.
 */
const started = new Set<ReturnType<typeof setTimeout>>();

function tracked<T extends (...args: any[]) => ReturnType<typeof setTimeout>>(start: T): T {
	return ((...args: Parameters<T>) => {
		const timer = start(...args);
		started.add(timer);
		return timer;
	}) as T;
}

export function trackTimers() {
	globalThis.setTimeout = tracked(globalThis.setTimeout);
	globalThis.setInterval = tracked(globalThis.setInterval);
}

export function cancelPendingTimers() {
	for (const timer of started) clearTimeout(timer);
	started.clear();
}
