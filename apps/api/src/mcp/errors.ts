import { ApiError } from './apiClient';

/**
 * REST status → Spanish tool message (plan §4.4). A denied tool is a normal
 * outcome, not a protocol failure (spec R7): the message goes as content with
 * isError=true and mentions what the caller's role lacks.
 */
export function messageFor(error: unknown): string {
	// Duck-typing in addition to instanceof: under jest the same module can be
	// loaded twice (the test's relative import vs the runtime's) and instanceof
	// is false across copies; the shape is what matters.
	const isApi = error instanceof ApiError || ((error as any)?.name === 'ApiError' && typeof (error as any)?.status === 'number');
	if (isApi) {
		switch ((error as ApiError).status) {
			case 401:
				return 'Sesión de Claude vencida o revocada. Genera un token nuevo en Emaús.';
			case 403:
				return `No tienes permiso para esto en este retiro. ${error.message}`;
			case 404:
				return 'No encontrado.';
			case 409:
			case 422:
			case 400:
				return error.message;
			default:
				return 'Error del servidor.';
		}
	}
	return 'Error inesperado.';
}
