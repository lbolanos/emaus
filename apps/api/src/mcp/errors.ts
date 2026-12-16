import { ApiError } from './apiClient';
import { AI_ASSISTANT_OPT_OUT } from '../services/aiAssistantService';

/**
 * REST status → Spanish tool message (plan §4.4). A denied tool is a normal
 * outcome, not a protocol failure (spec R7): the message goes as content with
 * isError=true and mentions what the caller's role lacks.
 *
 * Argument errors do not arrive here: the SDK validates the input schema
 * before calling the tool and answers with its own message.
 */
export function messageFor(error: unknown): string {
	// Duck-typing in addition to instanceof: under jest the same module can be
	// loaded twice (the test's relative import vs the runtime's) and instanceof
	// is false across copies; the shape is what matters.
	const apiError =
		error instanceof ApiError || ((error as any)?.name === 'ApiError' && typeof (error as any)?.status === 'number')
			? (error as ApiError)
			: null;
	if (apiError) {
		// Not a permission the caller lacks: someone in the retreat refused the
		// assistant (A8). The message already says what to do.
		if (apiError.status === 403 && apiError.code === AI_ASSISTANT_OPT_OUT) {
			return apiError.message;
		}
		switch (apiError.status) {
			case 401:
				return 'Sesión de Claude vencida o revocada. Genera un token nuevo en Emaús.';
			case 403:
				return `No tienes permiso para esto en este retiro. ${apiError.message}`;
			case 404:
				return 'No encontrado.';
			case 429:
				return 'Demasiadas solicitudes. Espera un minuto y vuelve a intentar.';
			case 409:
			case 422:
			case 400:
				return apiError.message;
			case 504:
				// A write may have been stored before the answer was lost: say so.
				return 'El servidor tardó demasiado en responder. Revisa si el cambio ya se aplicó antes de repetirlo.';
			default:
				return 'Error del servidor.';
		}
	}
	return 'Error inesperado.';
}
