import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * E2E coverage for shirt sizes in the public server registration flow.
 *
 * A server reported (2026-08-20) that after picking sizes for the shirts and the
 * jacket, the last step told him nothing had been selected: the summary was reading
 * the legacy needsWhiteShirt/needsBlueShirt/needsJacket fields instead of the
 * per-retreat shirt types the step-5 selects actually fill.
 *
 * These tests drive the real dialog against the running dev stack and cover:
 *
 *  - Step 5 lists every shirt type the retreat marks as optional for servers.
 *  - The step-6 summary shows the chosen size under each type's own name, and
 *    "No necesita" only where the server left the select alone.
 *  - The legacy labels never show up again.
 *  - The submitted payload carries `shirtSizes`, so the choice reaches the API.
 *  - Submitting without a single size asks once whether a shirt is needed, and
 *    "I want to pick a size" lands back on the step-5 selects.
 *
 * The flow always runs with `?test=true` (dry-run): the API validates the payload
 * and writes nothing, so the spec never creates participants in the dev database.
 *
 * Requires a public retreat with at least two shirt types available to servers.
 * Defaults to a public retreat of the dev database; any dated default eventually
 * expires (Celaya did on 2026-08-30), so the suite skips with a readable reason
 * once the retreat closes. Override with E2E_RETREAT_ID.
 */

type ShirtType = {
	id: string;
	name: string;
	optionalForServers: boolean;
	sortOrder: number;
	availableSizes?: string[];
};

// The dialog copy asserted below is the Spanish UI, so pin the locale: Playwright
// defaults to en-US and the app follows navigator.language when nothing is stored.
test.use({ locale: 'es-MX' });

const RETREAT_ID = process.env.E2E_RETREAT_ID ?? 'e9b3c568-050a-4d66-a99d-305f287a59df';
const REGISTRATION_URL = `/register/server/${RETREAT_ID}?test=true`;

const LEGACY_SHIRT_LABELS = [
	'Talla de camisa blanca',
	'Talla de camisa azul',
	'Talla de chaqueta',
];

async function fetchServerShirtTypes(request: APIRequestContext): Promise<ShirtType[]> {
	const response = await request.get(`/api/retreats/public/${RETREAT_ID}`);
	if (!response.ok()) return [];
	const retreat = await response.json();
	const types: ShirtType[] = retreat?.shirtTypes ?? [];
	return types
		.filter((t) => t.optionalForServers)
		.sort((a, b) => a.sortOrder - b.sortOrder);
}

/** Opens the dialog and skips the "already served before?" email lookup. */
async function openNewServerRegistration(page: Page) {
	await page.addInitScript(() => localStorage.setItem('preferred-locale', 'es'));
	await page.goto(REGISTRATION_URL);
	await page.getByRole('button', { name: /Regístrate Ahora/i }).click();
	await page.getByRole('button', { name: /Registrarme como nuevo/i }).click();
	await expect(page.locator('#firstName')).toBeVisible();
}

const clickNext = (page: Page) => page.getByRole('button', { name: /^Siguiente$/ }).click();

/**
 * Fills steps 1-4 with the minimum a server needs and lands on step 5.
 *
 * Each step waits for a field of the next one before typing: the wizard swaps
 * steps behind a transition, and `count()` does not auto-wait — counting the
 * health toggles too early silently skips them and the wizard refuses to advance.
 */
async function fillStepsUntilServerInfo(page: Page) {
	await page.locator('#firstName').fill('QA');
	await page.locator('#lastName').fill('Tallas Servidor');
	await page.locator('#nickname').fill('QA');
	await page.locator('#birthDate').fill('1985-04-10');
	await page.getByRole('combobox').first().click();
	await page.getByRole('option').first().click();
	await page.locator('#cellPhone').fill('4771234567');
	await page.locator('#email').fill('qa.shirt.sizes@example.com');
	await page.locator('#occupation').fill('QA');
	await page.getByRole('button', { name: /Acepto el aviso de privacidad/i }).click();
	await clickNext(page);

	await expect(page.locator('#street')).toBeVisible();
	await page.locator('#street').fill('Av. Juárez');
	await page.locator('#houseNumber').fill('123');
	await page.locator('#postalCode').fill('38000');
	await page.locator('#neighborhood').fill('Centro');
	await clickNext(page);

	// Health step: answer "No" to snoring, medication, diet and disability.
	const noButtons = page.getByRole('button', { name: 'No', exact: true });
	await expect(noButtons.first()).toBeVisible();
	const total = await noButtons.count();
	for (let i = 0; i < total; i++) await noButtons.nth(i).click();
	await clickNext(page);

	// Emergency contact is optional for servers.
	await expect(page.locator('#emergencyContact1Name')).toBeVisible();
	await clickNext(page);

	await expect(page.getByText('Registrar como angelito')).toBeVisible();
}

/** Advances from step 5 to the summary and waits for it to render. */
async function goToSummary(page: Page) {
	await clickNext(page);
	await expect(page.getByText('Por favor, revise su información')).toBeVisible();
}

async function pickSize(page: Page, shirtTypeId: string, size: string) {
	await page.locator(`#shirt-${shirtTypeId}`).click();
	await page.getByRole('option', { name: size, exact: true }).click();
}

/**
 * Sizes as the retreat configured them (M/L/XL/XXL by default). The spec picks
 * real options instead of hardcoded 'M'/'X' so it runs against any open
 * retreat — a dated default with different sizes made it red before
 * (2026-12-08, veracruzxxiv).
 */
const sizeOptions = (t: ShirtType) => (t.availableSizes?.length ? t.availableSizes : ['M', 'L', 'XL', 'XXL']);

/** Reads the summary row for a label as `[label, value]`. */
async function summaryRow(page: Page, label: string): Promise<string> {
	const row = page.locator('div', { hasText: new RegExp(`^${label}`) });
	return (await row.last().innerText()).trim();
}

test.describe('Server registration — shirt sizes', () => {
	test.beforeEach(async ({ request }) => {
		// A dated default retreat eventually expires: the landing then shows
		// "Este retiro ya terminó" and every test would die on the same 10s
		// timeout waiting for "Regístrate Ahora". Skip with a readable reason.
		const response = await request.get(`/api/retreats/public/${RETREAT_ID}`);
		const retreat = response.ok() ? await response.json() : null;
		test.skip(
			!retreat?.isPublic || retreat?.isRegistrationClosed,
			`Retreat ${RETREAT_ID} is not open for public registration`,
		);
	});

	test('step 5 offers every shirt type the retreat opens to servers', async ({ page, request }) => {
		const shirtTypes = await fetchServerShirtTypes(request);
		test.skip(shirtTypes.length === 0, `Retreat ${RETREAT_ID} has no shirt types for servers`);

		await openNewServerRegistration(page);
		await fillStepsUntilServerInfo(page);

		for (const type of shirtTypes) {
			await expect(page.locator(`#shirt-${type.id}`)).toBeVisible();
		}
	});

	test('summary shows the chosen size under each shirt type name', async ({ page, request }) => {
		const shirtTypes = await fetchServerShirtTypes(request);
		test.skip(shirtTypes.length < 2, `Retreat ${RETREAT_ID} needs 2+ shirt types for servers`);

		const [picked, ...untouched] = shirtTypes;
		const lastPicked = shirtTypes[shirtTypes.length - 1];
		const firstSize = sizeOptions(picked)[0];
		const lastSize = sizeOptions(lastPicked).find((s) => s !== firstSize) ?? firstSize;

		await openNewServerRegistration(page);
		await fillStepsUntilServerInfo(page);
		await pickSize(page, picked.id, firstSize);
		await pickSize(page, lastPicked.id, lastSize);
		await goToSummary(page);

		expect(await summaryRow(page, picked.name)).toContain(firstSize);
		expect(await summaryRow(page, lastPicked.name)).toContain(lastSize);

		// Types left alone say "No necesita" — and only those.
		for (const type of untouched.filter((t) => t.id !== lastPicked.id)) {
			expect(await summaryRow(page, type.name)).toContain('No necesita');
		}
	});

	test('summary never falls back to the legacy shirt fields', async ({ page, request }) => {
		const shirtTypes = await fetchServerShirtTypes(request);
		test.skip(shirtTypes.length === 0, `Retreat ${RETREAT_ID} has no shirt types for servers`);

		await openNewServerRegistration(page);
		await fillStepsUntilServerInfo(page);
		await pickSize(page, shirtTypes[0].id, 'M');
		await goToSummary(page);

		for (const label of LEGACY_SHIRT_LABELS) {
			await expect(page.getByText(label, { exact: false })).toHaveCount(0);
		}
	});

	test('asks before submitting when no size was chosen', async ({ page, request }) => {
		const shirtTypes = await fetchServerShirtTypes(request);
		test.skip(shirtTypes.length === 0, `Retreat ${RETREAT_ID} has no shirt types for servers`);

		await openNewServerRegistration(page);
		await fillStepsUntilServerInfo(page);
		await goToSummary(page);

		// Without a single size picked, the submit stops at the question instead
		// of sending anything.
		await page.getByRole('button', { name: /^Enviar$/ }).click();
		await expect(page.getByText('¿No necesitas playera?')).toBeVisible();

		// "I want to pick a size" goes back to the step-5 selects.
		await page.getByRole('button', { name: /Quiero elegir talla/i }).click();
		await expect(page.locator(`#shirt-${shirtTypes[0].id}`)).toBeVisible();

		// With a size picked, submitting no longer asks.
		await pickSize(page, shirtTypes[0].id, 'M');
		await goToSummary(page);
		const postRequest = page.waitForRequest(
			(r) => r.url().includes('/participants/new') && r.method() === 'POST',
		);
		await page.getByRole('button', { name: /^Enviar$/ }).click();
		const body = (await postRequest).postDataJSON();

		// Guard: the spec must never write to the database.
		expect(body.dryRun).toBe(true);
	});

	test('submitted payload carries the chosen sizes', async ({ page, request }) => {
		const shirtTypes = await fetchServerShirtTypes(request);
		test.skip(shirtTypes.length < 2, `Retreat ${RETREAT_ID} needs 2+ shirt types for servers`);

		const first = shirtTypes[0];
		const last = shirtTypes[shirtTypes.length - 1];
		const firstSize = sizeOptions(first)[0];
		const lastSize = sizeOptions(last).find((s) => s !== firstSize) ?? firstSize;

		await openNewServerRegistration(page);
		await fillStepsUntilServerInfo(page);
		await pickSize(page, first.id, firstSize);
		await pickSize(page, last.id, lastSize);
		await goToSummary(page);

		const postRequest = page.waitForRequest(
			(r) => r.url().includes('/participants/new') && r.method() === 'POST',
		);
		await page.getByRole('button', { name: /^Enviar$/ }).click();
		const body = (await postRequest).postDataJSON();

		// Guard: the spec must never write to the database.
		expect(body.dryRun).toBe(true);
		expect(body.shirtSizes).toEqual([
			{ shirtTypeId: first.id, size: firstSize },
			{ shirtTypeId: last.id, size: lastSize },
		]);
	});
});
