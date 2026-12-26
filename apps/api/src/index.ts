import 'reflect-metadata';
import express from 'express';
import 'express-async-errors';
import cors from 'cors';
import session from 'express-session';
import helmet from 'helmet';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { TypeormStore } from 'connect-typeorm';

import { initRealtime, emitScheduleUpcoming } from './realtime';
import { retreatScheduleService } from './services/retreatScheduleService';
import { createDefaultScheduleTemplate } from './data/scheduleTemplateSeeder';
import { createDefaultPreRetreatTaskTemplate } from './data/preRetreatTaskSeeder';
import { seedCanonicalResponsabilityAttachments } from './data/responsabilityAttachmentSeeder';

import { AppDataSource } from './data-source';
import { Session } from './entities/session.entity';
import mainRouter from './routes';
import { passport } from './services/authService';
import { config } from './config';
import { errorHandler } from './middleware/errorHandler';
import { bodyValueLimit } from './middleware/bodyValueLimit';
import { MigrationVerifier } from './database/migration-verifier';
import { roleCleanupService } from './services/roleCleanupService';
import { attachmentHistoryCleanupService } from './services/attachmentHistoryCleanupService';
import { auditRetentionService } from './services/auditRetentionService';
import { idempotencyService } from './services/idempotencyService';
import { healthDataRetentionService } from './services/healthDataRetentionService';
import { santisimoReminderService } from './services/santisimoReminderService';
import { meetingInstanceGeneratorService } from './services/meetingInstanceGeneratorService';
import { passwordResetCleanupService } from './services/passwordResetCleanupService';
import { startApiTokenPurge } from './services/apiTokenService';
import { messageSequenceService } from './services/messageSequenceService';
import {
	startScheduledTasks as waBridgeStartScheduledTasks,
	waBridgeShutdown,
} from './services/waBridge';
import { PerformanceMiddleware, PerformanceRequest } from './middleware/performanceMiddleware';
import { performanceOptimizationService } from './services/performanceOptimizationService';
import { csrfMiddleware, ensureCsrfToken } from './middleware/csrfAlternative';
import { apiLimiter } from './middleware/rateLimiting';
import { requestContextMiddleware } from './middleware/requestContext';
import { enforceAbsoluteSessionExpiry } from './middleware/sessionExpiry';
import { bearerAuth, skipForBearer } from './middleware/bearerAuth';
import { mountMcp } from './mcp/server';

// Extend express-session
declare module 'express-session' {
	interface SessionData {
		csrfToken?: string;
		// Epoch ms del login. Sella la sesión para imponer un techo absoluto de
		// vida (independiente del rolling de inactividad).
		loginAt?: number;
	}
}

async function main() {
	const app = express();
	app.set('trust proxy', 1);
	const port = process.env.PORT || 3084;

	// --- 1. Initialize Database Connection ---
	await AppDataSource.initialize();

	// --- 2. Basic Middleware ---

	// Dynamic CSP based on environment - get frontend URL from .env
	const frontendUrl = config.frontend.url;
	const isDevelopment = frontendUrl.includes('localhost');

	// Build connect-src array dynamically
	const connectSrc = [
		"'self'",
		'https://*.googleapis.com',
		'https://*.gstatic.com',
		// Always include the frontend URL from environment
		frontendUrl,
	];

	// Add localhost URLs for development
	if (isDevelopment) {
		connectSrc.push('http://localhost:5173', 'http://localhost:3084');
	}

	app.use(
		cors({
			origin: (origin, callback) => {
				// In production, block requests with no Origin header to prevent
				// server-side scripts from making cross-origin requests with cookies.
				// In development, allow for curl/Postman convenience.
				if (!origin) {
					if (isDevelopment) return callback(null, true);
					return callback(null, false);
				}
				// Allow configured frontend URL and localhost
				const allowed = [frontendUrl, 'http://localhost:5173', 'http://localhost:3084'];
				if (allowed.includes(origin)) {
					return callback(null, origin);
				}
				// Allow ngrok tunnels in development only
				if (isDevelopment && (origin.endsWith('.ngrok-free.dev') || origin.endsWith('.ngrok.io'))) {
					return callback(null, origin);
				}
				// Allow SSH tunnel in development only (emaus.cc domain)
				if (isDevelopment && origin.startsWith('http://emaus.cc:')) {
					return callback(null, origin);
				}
				console.warn(`[CORS] Blocked origin: ${origin}`);
				callback(new Error('Not allowed by CORS'));
			},
			credentials: true,
		}),
	);
	app.use(
		helmet({
			contentSecurityPolicy: {
				directives: {
					defaultSrc: ["'self'"],
					styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
					scriptSrc: [
						"'self'",
						'https://maps.googleapis.com',
						'https://www.google.com', // reCAPTCHA
						'https://www.gstatic.com', // reCAPTCHA
						// REMOVED: "'unsafe-eval'" - not needed for modern Google Maps
					],
					imgSrc: ["'self'", 'data:', 'https:', 'blob:'],
					fontSrc: ["'self'", 'https:', 'data:'],
					connectSrc,
					objectSrc: ["'none'"],
					frameSrc: ['https://www.google.com'], // reCAPTCHA
				},
			},
			crossOriginEmbedderPolicy: false,
			referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
		}),
	);
	// 32mb SOLO para el webhook de cartas (Cloudflare Email Worker → API): con
	// aceptación parcial (D11 revisado), el Worker puede mandar hasta 16 MB de
	// adjuntos que en base64 son ~21.3 MB de JSON al que se suma el texto del
	// email — 24mb rechazaría payloads DENTRO del contrato. Va ANTES del global —
	// body-parser marca req._body y el parser de abajo no re-parsea el request.
	// La auth es el header secret, no la sesión.
	app.use('/api/letters/webhook', express.json({ limit: '32mb' }));
	// 5mb: las fotos de recuerdos viajan como data-URI base64 (una imagen de ~2MB
	// binario ≈ 2.7MB en base64). El tamaño real de imagen se acota aguas abajo
	// (createRetreatMemoryPhotoSchema y imageService, 2MB binario). Un body que
	// supere este límite recibe 413 (ver errorHandler), no 500.
	app.use(express.json({ limit: '5mb' }));
	// After both JSON parsers and before the session, so no route validates an oversized body.
	app.use(bodyValueLimit);

	// --- 3. Session and Auth Middleware (AFTER DB connection) ---
	const sessionRepository = AppDataSource.getRepository(Session);
	const sessionMaxAgeMs = config.session.maxAgeDays * 24 * 60 * 60 * 1000;
	const sessionMiddleware = session({
		store: new TypeormStore({
			cleanupLimit: 2,
			limitSubquery: false,
			ttl: config.session.maxAgeDays * 24 * 60 * 60, // segundos
		}).connect(sessionRepository),
		secret: config.session.secret,
		resave: false,
		saveUninitialized: false,
		rolling: true, // Renueva la cookie en cada respuesta → expira por inactividad
		cookie: {
			httpOnly: true,
			secure: config.env === 'production', // Always secure in production
			sameSite: 'strict', // Strongest CSRF protection
			maxAge: sessionMaxAgeMs,
			domain: config.env === 'production' ? config.session.cookieDomain : undefined,
			path: '/',
		},
		name: config.session.cookieName, // 'emaus.sid' salvo SESSION_COOKIE_NAME (worktrees)
		proxy: config.env === 'production', // Trust proxy in production
	});
	// MCP bearer (specs/mcp-server D4): requests carrying a token create no
	// session and skip the cookie flow — session and passport run for the rest.
	app.use(skipForBearer(sessionMiddleware));
	app.use(skipForBearer(passport.initialize()));
	app.use(skipForBearer(passport.session()));

	// The bearer authenticates BEFORE the session ceiling and the audit context,
	// so req.user and the MCP channel are ready downstream. It then runs ahead
	// of the API's general limiter, which is why it bounds by itself what a
	// flood of made-up tokens can cost (see middleware/tokenFlood.ts).
	app.use('/api', bearerAuth);

	// Techo absoluto de sesión: caduca a los N días del login pese al rolling.
	app.use(enforceAbsoluteSessionExpiry);

	// Captura del actor (userId/ip/userAgent) en AsyncLocalStorage para la auditoría
	// de dominio. Va DESPUÉS de passport.session() (para tener req.user) y ANTES de
	// las rutas, de modo que cualquier service downstream pueda leer el contexto.
	app.use(requestContextMiddleware);

	// --- 4. Performance, CSRF, and API Routes ---
	app.use((req, res, next) =>
		PerformanceMiddleware.trackPerformance(req as PerformanceRequest, res, next),
	);
	app.use((req, res, next) =>
		PerformanceMiddleware.optimizePermissionCheck(req as PerformanceRequest, res, next),
	);
	app.use((req, res, next) =>
		PerformanceMiddleware.optimizeRetreatUserQuery(req as PerformanceRequest, res, next),
	);
	app.use((req, res, next) =>
		PerformanceMiddleware.invalidateCacheOnChanges(req as PerformanceRequest, res, next),
	);
	app.use((req, res, next) =>
		PerformanceMiddleware.monitorMemory(req as PerformanceRequest, res, next),
	);
	app.use((req, res, next) =>
		PerformanceMiddleware.optimizeDatabaseQueries(req as PerformanceRequest, res, next),
	);
	// A bearer token carries no cookie: with no session there is no CSRF to
	// validate nor token to generate (and no session rows per MCP call).
	app.use(skipForBearer((req, res, next) =>
		csrfMiddleware.generateToken(req as PerformanceRequest, res, next),
	));

	app.get('/health', (_req, res) => {
		res.json({ status: 'ok', timestamp: new Date().toISOString(), service: 'emaus-api' });
	});

	// Apply global API rate limiter (covers csrf-token and all /api routes)
	app.use('/api', apiLimiter);

	// The one anonymous route that mints a CSRF token (and with it a session).
	app.get('/api/csrf-token', (req, res) => {
		const csrfToken = ensureCsrfToken(req);
		res.setHeader('X-CSRF-Token', csrfToken);
		res.json({ csrfToken });
	});

	// MCP endpoint (specs/mcp-server): BEFORE mainRouter, behind its own gate.
	mountMcp(app);

	app.use('/api', mainRouter);

	// --- 5. Static File Serving for Frontend ---
	const __filename = fileURLToPath(import.meta.url);
	const __dirname = path.dirname(__filename);
	const webAppPath = path.resolve(__dirname, '..', '..', '..', 'apps', 'web', 'dist');
	app.use(express.static(webAppPath));
	app.get('*', (_req, res) => {
		res.sendFile(path.join(webAppPath, 'index.html'));
	});

	// --- 6. Error Handler (must be last) ---
	app.use(errorHandler);

	// --- 7. Post-Init Services ---
	const verifier = new MigrationVerifier(AppDataSource, {
		...config.migrations,
		logLevel: (config.migrations.logLevel as any) || 'info',
	});
	const result = await verifier.verify();
	verifier.logResult(result);

	// warnOnly tolerates pending migrations, not a missing chain: with no
	// migration files to read, nothing can be said about the schema, and the
	// API would serve new code on an old one.
	if (!result.success && (!config.migrations.warnOnly || result.fatal)) {
		console.error('❌ Migration verification failed. Shutting down.');
		process.exit(1);
	}

	roleCleanupService.startScheduledTasks();
	passwordResetCleanupService.startScheduledTasks();
	startApiTokenPurge();
	attachmentHistoryCleanupService.startScheduledTasks();
	auditRetentionService.startScheduledTasks();
	idempotencyService.startScheduledTasks();
	healthDataRetentionService.startScheduledTasks();
	santisimoReminderService.startScheduledTasks();
	meetingInstanceGeneratorService.startScheduledTasks();
	messageSequenceService.startScheduledTasks();
	// Puente WhatsApp de solo lectura (specs/whatsapp-inbox): respawn de links,
	// poller de ingesta y retención (la retención corre siempre, ver FR7).
	waBridgeStartScheduledTasks();
	await performanceOptimizationService.optimizeHeavyQueries();

	// Ensure minuto-a-minuto default templates exist (idempotent by name).
	try {
		await createDefaultScheduleTemplate();
	} catch (err) {
		console.warn('[scheduleTemplateSeeder] bootstrap error', err);
	}

	// Ensure pre-retreat task default template exists (idempotent by name).
	try {
		await createDefaultPreRetreatTaskTemplate();
	} catch (err) {
		console.warn('[preRetreatTaskSeeder] bootstrap error', err);
	}

	// Importa los guiones de las charlas/roles (description → markdown attachment).
	// Idempotente: solo crea si no existe ya un attachment para ese nombre.
	try {
		const r = await seedCanonicalResponsabilityAttachments();
		if (r.created > 0) {
			console.log(
				`[responsabilityAttachmentSeeder] ${r.created} guion(es) importados, ${r.skipped} ya existentes`,
			);
		}
	} catch (err) {
		console.warn('[responsabilityAttachmentSeeder] bootstrap error', err);
	}

	// --- 8. Start Server ---
	const httpServer = http.createServer(app);
	initRealtime(httpServer, sessionMiddleware);
	// Production sets API_BIND_HOST=127.0.0.1 (ecosystem.config.js): only nginx, on the same
	// host, talks to the API. Unset (dev, tests), Node listens on every interface.
	httpServer.listen(Number(port), process.env.API_BIND_HOST || undefined, () => {
		console.log(`✅ Server is running on http://localhost:${port}`);
	});

	// Minuto-a-minuto "upcoming" broadcaster: every 60s, look for items
	// scheduled to start within the next 10 minutes and notify responsables.
	const ONE_MINUTE = 60_000;
	const alreadyNotified = new Map<string, Set<number>>();
	const upcomingTimer = setInterval(async () => {
		try {
			const upcoming = await retreatScheduleService.listUpcoming(10);
			for (const item of upcoming) {
				const minutesUntil = Math.max(
					0,
					Math.round((item.startTime.getTime() - Date.now()) / 60000),
				);
				// Fire once per threshold (10, 5, 0) per item
				const threshold =
					minutesUntil <= 0 ? 0 : minutesUntil <= 5 ? 5 : minutesUntil <= 10 ? 10 : null;
				if (threshold === null) continue;
				const seen = alreadyNotified.get(item.id) ?? new Set<number>();
				if (seen.has(threshold)) continue;
				seen.add(threshold);
				alreadyNotified.set(item.id, seen);
				emitScheduleUpcoming({
					retreatId: item.retreatId,
					itemId: item.id,
					name: item.name,
					startTime: item.startTime.toISOString(),
					minutesUntil,
					targetParticipantIds: item.targetParticipantIds,
				});
			}
			// Evict entries older than 30 minutes to keep the map bounded
			if (alreadyNotified.size > 5000) alreadyNotified.clear();
		} catch (err) {
			console.warn('[schedule:upcoming] tick error', err);
		}
	}, ONE_MINUTE);

	// Graceful shutdown: close the listen port before exiting so PM2's next child can
	// bind it. Without this, PM2 SIGINT-then-SIGKILLs the old process while
	// httpServer keeps the port LISTEN; the next child crashes with EADDRINUSE
	// in a loop until manual intervention. See LIGHTSAIL_MIGRATION_NOTES.md §17.
	let shuttingDown = false;
	const gracefulShutdown = (signal: string) => {
		if (shuttingDown) return;
		shuttingDown = true;
		console.log(`📥 ${signal} received — shutting down`);
		clearInterval(upcomingTimer);
		// Hijos wacli del puente: SIGTERM → SIGKILL para no dejarlos con el lock
		// del store (specs/whatsapp-inbox).
		waBridgeShutdown();

		// Watchdog: if close() hangs (eg. open WS connections), force-exit so
		// PM2 can rebind. 8s leaves headroom under PM2's kill_timeout=10000.
		const forceExit = setTimeout(() => {
			console.warn('⚠ shutdown timed out (8s), forcing exit');
			process.exit(1);
		}, 8000);
		forceExit.unref();

		httpServer.close((err) => {
			if (err) console.error('httpServer.close error:', err);
			AppDataSource.destroy()
				.catch((e) => console.error('AppDataSource.destroy error:', e))
				.finally(() => {
					console.log('✓ Shutdown complete');
					process.exit(0);
				});
		});
	};
	process.on('SIGINT', () => gracefulShutdown('SIGINT'));
	process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

	// Hot reload (vite-node --watch, solo dev): el watcher re-ejecuta el entry en el
	// MISMO proceso. Sin esto, el httpServer anterior retiene el puerto, el nuevo
	// listen() muere con EADDRINUSE y el proceso queda sirviendo CÓDIGO VIEJO en
	// silencio ("watcher pegado") hasta reiniciar a mano. Cerrar server, timer y
	// conexión antes de la re-ejecución. En prod (bundle Rollup) import.meta.hot
	// es undefined y este bloque no hace nada.
	const hot = (import.meta as any).hot;
	if (hot) {
		hot.accept?.(() => {});
		hot.dispose(() => {
			console.log('♻️  Hot reload: cerrando server anterior');
			clearInterval(upcomingTimer);
			httpServer.close();
			void AppDataSource.destroy().catch(() => {});
		});
	}
}

main().catch((err) => {
	console.error('💥 CRITICAL ERROR during application startup:', err);
	process.exit(1);
});
