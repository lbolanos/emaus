import { ApiError } from './apiClient';

/**
 * REST status → Spanish tool message (plan §4.4). A denied tool is a normal
 * outcome, not a protocol failure (spec R7): the message goes as content with
 * isError=true and mentions what the caller's role lacks.
 */
export function messageFor(error: unknown): string {
	// Duck-typing además de instanceof: en jest el mismo módulo puede cargar
	// dos veces (import relativo del test vs del runtime) y instanceof da
	// false entre copias; el shape es lo que importa.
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
