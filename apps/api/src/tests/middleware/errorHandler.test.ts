import { errorHandler } from '@/middleware/errorHandler';

function mockRes() {
	const res: any = { statusCode: 200, body: undefined, headersSent: false };
	res.status = (code: number) => {
		res.statusCode = code;
		return res;
	};
	res.json = (body: any) => {
		res.body = body;
		return res;
	};
	return res;
}

/**
 * errorHandler: mapea el body demasiado grande a 413 (antes caía en 500 genérico).
 */
describe('errorHandler', () => {
	it('mapea PayloadTooLargeError (type entity.too.large) a 413', () => {
		const err: any = new Error('request entity too large');
		err.type = 'entity.too.large';
		err.status = 413;
		const res = mockRes();
		errorHandler(err, {} as any, res, (() => {}) as any);
		expect(res.statusCode).toBe(413);
		expect(res.body.message).toMatch(/demasiado grande/i);
	});

	it('mapea JSON mal formado (type entity.parse.failed) a 400', () => {
		const err: any = new SyntaxError('Unexpected token n in JSON at position 1');
		err.type = 'entity.parse.failed';
		err.status = 400;
		const res = mockRes();
		errorHandler(err, { method: 'POST', originalUrl: '/api/mcp' } as any, res, (() => {}) as any);
		expect(res.statusCode).toBe(400);
		expect(res.body.message).toMatch(/json/i);
	});

	it('errores de validación conocidos → 400 con el mensaje', () => {
		const res = mockRes();
		errorHandler(new Error('Participant not found'), {} as any, res, (() => {}) as any);
		expect(res.statusCode).toBe(400);
	});

	it('error inesperado → 500 genérico', () => {
		const res = mockRes();
		errorHandler(new Error('boom'), {} as any, res, (() => {}) as any);
		expect(res.statusCode).toBe(500);
		expect(res.body.message).toBe('Internal Server Error');
	});

	// Round 5, M7: un fallo del servidor o de un proveedor externo llevaba en
	// su mensaje una palabra de la lista ("invalid", "not found") y salía
	// entero al cliente, con la ruta del archivo o la respuesta del proveedor.
	describe('fallos del servidor que parecen de validación', () => {
		const systemError = Object.assign(
			new Error("ENOENT: no such file or directory, open '/var/log/emaus/api.log'"),
			{ errno: -2, code: 'ENOENT', syscall: 'open', path: '/var/log/emaus/api.log' },
		);

		it.each([
			['un error del sistema con ruta de archivo', systemError],
			[
				'un error del sistema vuelto a lanzar como Error simple',
				new Error("EINVAL: invalid argument, open '/var/log/emaus/api.log'"),
			],
			[
				'la respuesta de un proveedor externo',
				Object.assign(new Error('API key not valid. Please pass a valid API key.'), {
					isAxiosError: true,
					response: { status: 400 },
				}),
			],
		])('%s → 500 genérico, sin el mensaje', (_name, err) => {
			const res = mockRes();
			errorHandler(err, {} as any, res, (() => {}) as any);
			expect(res.statusCode).toBe(500);
			expect(res.body).toEqual({ message: 'Internal Server Error' });
			expect(JSON.stringify(res.body)).not.toMatch(/\/var\/|API key/);
		});

		it('los errores del dominio siguen yendo como 400 con su mensaje', () => {
			const res = mockRes();
			errorHandler(new Error('No se puede asignar: el retiro no tiene casa'), {} as any, res, (() => {}) as any);
			expect(res.statusCode).toBe(400);
			expect(res.body.message).toBe('No se puede asignar: el retiro no tiene casa');
		});
	});
});
