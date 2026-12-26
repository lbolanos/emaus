import { it, expect, vi } from 'vitest';
import { cancelPendingTimers } from './pendingTimers';

it('setup.ts tracks the timers of a test file, so they can be cancelled when it ends', async () => {
	const late = vi.fn();
	setTimeout(late, 5);
	window.setTimeout(late, 5);
	setInterval(late, 5);

	cancelPendingTimers();
	await new Promise((resolve) => setTimeout(resolve, 40));

	expect(late).not.toHaveBeenCalled();
});
