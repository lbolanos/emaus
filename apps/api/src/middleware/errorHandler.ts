import { Request, Response, NextFunction } from 'express';

export const errorHandler = (err: Error, req: Request, res: Response, next: NextFunction) => {
	// Body demasiado grande (body-parser lanza con type 'entity.too.large'/status 413).
	// Mapear a 413 explícito en vez del 500 genérico.
	const anyErr = err as any;
	if (anyErr?.type === 'entity.too.large' || anyErr?.status === 413 || anyErr?.statusCode === 413) {
		console.warn(`[PAYLOAD TOO LARGE] ${req.method} ${req.originalUrl}`);
		if (res.headersSent) {
			return next(err);
		}
		return res.status(413).json({ message: 'El contenido enviado es demasiado grande' });
	}

	// JSON mal formado (body-parser lanza con type 'entity.parse.failed'): es un
	// error del cliente. Antes caía en el 500 genérico, con su traza en el log.
	if (anyErr?.type === 'entity.parse.failed') {
		console.warn(`[BAD JSON] ${req.method} ${req.originalUrl}`);
		if (res.headersSent) {
			return next(err);
		}
		return res.status(400).json({ message: 'JSON inválido' });
	}

	// Check for validation errors (these should return 400 with the actual message)
	const validationErrorPatterns = [
		'No se puede asignar:',
		'ya existe un participante',
		'not found',
		'cannot assign',
		'invalid',
		'does not exist',
	];

	const isValidationError = validationErrorPatterns.some((pattern) =>
		err.message.toLowerCase().includes(pattern.toLowerCase()),
	);

	if (isValidationError) {
		// For validation errors, log at warn level and return 400 with the actual message
		console.warn(`[VALIDATION ERROR] ${req.method} ${req.originalUrl}: ${err.message}`);
		if (res.headersSent) {
			return next(err);
		}
		return res.status(400).json({ message: err.message });
	}

	// For unexpected errors, log at error level and return 500
	console.error('---------------------');
	console.error('An unexpected error occurred:');
	console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`);
	console.error('Error:', err.message);
	if (process.env.NODE_ENV !== 'production') {
		console.error('Error stack:', err.stack);
	}
	console.error('---------------------');

	if (res.headersSent) {
		return next(err);
	}

	res.status(500).json({ message: 'Internal Server Error' });
};
