import { Request, Response, NextFunction } from 'express';
import { AI_ASSISTANT_OPT_OUT } from '../services/aiAssistantService';

export const errorHandler = (err: Error, req: Request, res: Response, next: NextFunction) => {
	const anyErr = err as any;

	// A person refused the AI assistant for this retreat (specs/mcp-server,
	// A8): a refusal with its own message, not a server failure.
	if (anyErr?.code === AI_ASSISTANT_OPT_OUT) {
		if (res.headersSent) {
			return next(err);
		}
		return res.status(403).json({ message: err.message, error: AI_ASSISTANT_OPT_OUT });
	}

	// Body demasiado grande (body-parser lanza con type 'entity.too.large'/status 413).
	// Mapear a 413 explícito en vez del 500 genérico.
	if (anyErr?.type === 'entity.too.large' || anyErr?.status === 413 || anyErr?.statusCode === 413) {
		console.warn(`[PAYLOAD TOO LARGE] ${req.method} ${req.originalUrl}`);
		if (res.headersSent) {
			return next(err);
		}
		return res.status(413).json({ message: 'El contenido enviado es demasiado grande' });
	}

	// A body that is not valid JSON is the client's mistake, not a server error.
	if (anyErr?.type === 'entity.parse.failed') {
		console.warn(`[MALFORMED JSON] ${req.method} ${req.originalUrl}`);
		if (res.headersSent) {
			return next(err);
		}
		return res.status(400).json({ message: 'El cuerpo de la petición no es JSON válido' });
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

	/**
	 * A failure of the server's own —the filesystem, a network call, an outside
	 * provider— is never about what the client sent, and its message is not for
	 * the client either: "EINVAL: invalid argument, open '/var/log/…'" or "API
	 * key not valid" match the patterns above and went out as a 400 with the
	 * path or the provider's answer. Only an error of no particular kind, whose
	 * message reads like the domain's, is answered as a validation error.
	 */
	const isSystemFailure =
		typeof anyErr?.syscall === 'string' ||
		(anyErr?.errno != null && !String(anyErr?.code ?? '').startsWith('SQLITE')) ||
		anyErr?.isAxiosError === true ||
		anyErr?.response != null ||
		/^\s*(E[A-Z]{2,9}|SQLITE_[A-Z_]+):/.test(err.message);

	if (isValidationError && !isSystemFailure) {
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
