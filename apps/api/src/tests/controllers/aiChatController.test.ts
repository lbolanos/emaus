/**
 * The assistant's answer is streamed after the headers are out, so a failure half way cannot
 * become an HTTP error. It must still stay inside the handler: an escaped rejection kills the API.
 */
jest.mock('@/services/aiChatService', () => ({
	createChatStream: jest.fn(),
	isConfigured: jest.fn(() => true),
}));
jest.mock('@/data-source', () => ({ AppDataSource: { getRepository: jest.fn() } }));

import { streamChat } from '@/controllers/aiChatController';
import { createChatStream } from '@/services/aiChatService';

const request = () =>
	({ body: { messages: [{ role: 'user', parts: [] }] }, user: { id: 'u-1' } }) as any;
const response = () => ({ headersSent: false, end: jest.fn() }) as any;

describe('streamChat', () => {
	it('keeps a failure half way inside the handler and closes the answer', async () => {
		const res = response();
		const next = jest.fn();
		(createChatStream as jest.Mock).mockResolvedValue({
			pipeUIMessageStreamToResponse: async (r: any) => {
				r.headersSent = true;
				await new Promise((resolve) => setImmediate(resolve));
				throw new Error('provider connection lost');
			},
		});

		await streamChat(request(), res, next);

		expect(res.end).toHaveBeenCalledTimes(1);
		expect(next).not.toHaveBeenCalled();
	});

	it('does not return before the answer is complete', async () => {
		let finished = false;
		(createChatStream as jest.Mock).mockResolvedValue({
			pipeUIMessageStreamToResponse: async () => {
				await new Promise((resolve) => setImmediate(resolve));
				finished = true;
			},
		});

		await streamChat(request(), response(), jest.fn());

		expect(finished).toBe(true);
	});

	it('hands an error before the first byte to the error middleware', async () => {
		const res = response();
		const next = jest.fn();
		const error = new Error('no model');
		(createChatStream as jest.Mock).mockRejectedValue(error);

		await streamChat(request(), res, next);

		expect(next).toHaveBeenCalledWith(error);
		expect(res.end).not.toHaveBeenCalled();
	});
});
