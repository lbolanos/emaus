/**
 * Speaker search returns five fields per row — never the whole ficha.
 *
 * The search is cross-retreat BY DESIGN (charlistas are reused between
 * retreats), so this endpoint must not be "fixed" by scoping it to a retreat;
 * what must not happen is the service's whole Participant rows — health,
 * emergency contacts, notes — leaving the API through it.
 */
import { searchSpeakers } from '../../controllers/responsabilityController';
import { searchSpeakers as searchSpeakersService } from '../../services/responsabilityService';

jest.mock('../../services/responsabilityService', () => ({
	...jest.requireActual('../../services/responsabilityService'),
	searchSpeakers: jest.fn(),
}));

const mockedSearch = searchSpeakersService as jest.Mock;

const speaker = {
	id: 'p-1',
	firstName: 'Ana',
	lastName: 'Ruiz',
	cellPhone: '5512345678',
	email: 'ana@example.test',
	medicationDetails: 'Losartán',
	notes: 'toma losartán en ayunas',
	emergencyContact1Name: 'Madre',
	emergencyContact1CellPhone: '5587654321',
	address: 'Calle 1',
	birthDate: '1990-05-10',
	retreatId: 'r-9',
};

function mockRes() {
	const res: any = { statusCode: 200, body: undefined };
	res.status = jest.fn((code: number) => {
		res.statusCode = code;
		return res;
	});
	res.json = jest.fn((body: any) => {
		res.body = body;
		return res;
	});
	return res;
}

describe('searchSpeakers response shape (round 3)', () => {
	beforeEach(() => {
		mockedSearch.mockReset();
		mockedSearch.mockResolvedValue([speaker]);
	});

	it('returns exactly the five fields the picker shows', async () => {
		const res = mockRes();
		await searchSpeakers({ query: { q: 'ana', retreatId: 'r-1' }, user: { id: 'u-1' } } as any, res, jest.fn());

		expect(res.json).toHaveBeenCalledTimes(1);
		const rows = res.body as Array<Record<string, unknown>>;
		expect(rows).toHaveLength(1);
		expect(Object.keys(rows[0]).sort()).toEqual(['cellPhone', 'email', 'firstName', 'id', 'lastName']);
		expect(rows[0]).toEqual({
			id: 'p-1',
			firstName: 'Ana',
			lastName: 'Ruiz',
			cellPhone: '5512345678',
			email: 'ana@example.test',
		});
	});

	it('never carries health, emergency-contact or free-text fields', async () => {
		const res = mockRes();
		await searchSpeakers({ query: { q: 'ana' }, user: { id: 'u-1' } } as any, res, jest.fn());
		const serialized = JSON.stringify(res.body);
		for (const leaked of ['Losartán', 'losartán', 'Madre', '5587654321', 'Calle 1', 'medicationDetails', 'notes']) {
			expect(serialized).not.toContain(leaked);
		}
	});

	it('stays cross-retreat by design: retreatId is passed through and orders only', async () => {
		const res = mockRes();
		await searchSpeakers({ query: { q: 'ana', retreatId: 'r-1' }, user: { id: 'u-1' } } as any, res, jest.fn());
		expect(mockedSearch).toHaveBeenCalledWith('ana', 'r-1');
		// A speaker whose ficha belongs to another retreat is still returned.
		expect((res.body as Array<any>)[0].id).toBe('p-1');
	});

	it('still rejects an empty query with 400', async () => {
		const res = mockRes();
		await searchSpeakers({ query: {}, user: { id: 'u-1' } } as any, res, jest.fn());
		expect(res.status).toHaveBeenCalledWith(400);
		expect(mockedSearch).not.toHaveBeenCalled();
	});
});
