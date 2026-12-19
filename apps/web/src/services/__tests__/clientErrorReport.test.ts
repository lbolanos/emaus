import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/config/runtimeConfig', () => ({ getApiUrl: () => '/api' }))

import { redactPagePath, reportVueError, resetReportedVueErrors } from '../clientErrorReport'

describe('redactPagePath', () => {
	it('hides the token of routes that carry one in the path', () => {
		expect(redactPagePath('/accept-invitation/abc123')).toBe('/accept-invitation/<token>')
		expect(redactPagePath('/album/secret-token/photos')).toBe('/album/<token>/photos')
		expect(redactPagePath('/eliminar-datos/t0k3n')).toBe('/eliminar-datos/<token>')
	})

	it('keeps paths without secrets, retreat ids included', () => {
		const path = '/register/walker/23486246-2fbd-4438-a8fe-b688bc99f566'
		expect(redactPagePath(path)).toBe(path)
	})
})

describe('reportVueError', () => {
	const sendBeacon = vi.fn((_url: string, _data?: unknown) => true)

	beforeEach(() => {
		resetReportedVueErrors()
		sendBeacon.mockClear()
		Object.defineProperty(navigator, 'sendBeacon', { value: sendBeacon, configurable: true })
	})

	afterEach(() => {
		vi.unstubAllGlobals()
	})

	const visit = (pathname: string) => vi.stubGlobal('location', { pathname })

	const sentBodies = async () =>
		Promise.all(sendBeacon.mock.calls.map(([, blob]) => (blob as Blob).text().then(JSON.parse)))

	it('sends the render error to the public client-error endpoint', async () => {
		visit('/register/walker/r1')
		reportVueError(new SyntaxError('Invalid linked format'), 'render function')

		expect(sendBeacon).toHaveBeenCalledTimes(1)
		expect(sendBeacon.mock.calls[0][0]).toBe('/api/telemetry/public/client-error')
		const [body] = await sentBodies()
		expect(body).toMatchObject({
			context: 'vue:render function',
			message: 'SyntaxError: Invalid linked format',
			page: '/register/walker/r1',
		})
	})

	it('reports each distinct error once per page load', () => {
		const err = new Error('boom')
		reportVueError(err, 'render function')
		reportVueError(err, 'render function')
		expect(sendBeacon).toHaveBeenCalledTimes(1)
	})

	it('caps the number of reports so a render loop cannot flood the log', () => {
		for (let i = 0; i < 20; i++) reportVueError(new Error(`e${i}`), 'render function')
		expect(sendBeacon).toHaveBeenCalledTimes(5)
	})

	it('does not leak an invitation token through the page path', async () => {
		visit('/accept-invitation/live-token-value')
		reportVueError(new Error('x'), 'setup function')
		const [body] = await sentBodies()
		expect(body.page).toBe('/accept-invitation/<token>')
	})

	it('never throws, whatever it is given', () => {
		expect(() => reportVueError(undefined, 'render function')).not.toThrow()
		expect(() => reportVueError({ weird: true }, 'watcher callback')).not.toThrow()
	})
})
