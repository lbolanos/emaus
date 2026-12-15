import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildBedMapPrintHtml } from '../houseBedMapPrint';

// Round 5: the printable bed map was assembled as an HTML string with the
// house name, floor label, room and bed numbers pasted in raw, and written
// into a new window with `document.write`. A name with a tag ran there.

const SCRIPT = '<img src=x onerror="alert(1)">';

const house = (over: Record<string, unknown> = {}) =>
	({
		id: 'h1',
		name: `Casa ${SCRIPT}`,
		floorLabels: { 1: `Planta ${SCRIPT}` },
		beds: [
			{ floor: 1, roomNumber: `10${SCRIPT}`, bedNumber: `A${SCRIPT}`, type: 'normal', defaultUsage: 'walker' },
			{ floor: 1, roomNumber: '10', bedNumber: 'B', type: `tipo${SCRIPT}`, defaultUsage: 'server', floorLabel: `Ala ${SCRIPT}` },
			{ floor: 2, roomNumber: '3', bedNumber: '1', type: 'colchon', defaultUsage: 'server' },
		],
		...over,
	}) as any;

describe('buildBedMapPrintHtml', () => {
	it('escapes every captured value it prints', () => {
		const html = buildBedMapPrintHtml(house());

		expect(html).not.toContain('<img');
		expect(html).not.toContain('onerror="alert');
		expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
		// The title of the window is markup too.
		expect(html).toMatch(/<title>Mapa de Camas - Casa &lt;img/);
	});

	it('keeps the layout it had: legend, floors, rooms and beds', () => {
		const html = buildBedMapPrintHtml(house());

		expect(html).toContain('<strong style="display:block;margin-bottom:6px">Leyenda:</strong>');
		expect(html).toContain('Planta &lt;img');
		// The bed's own floor label, when it has one, follows the floor's name.
		expect(html).toContain('Ala &lt;img');
		expect(html).toContain('Piso 2');
		expect(html).toContain('Hab. 10&lt;img');
		expect(html).toContain('Hab. 3');
		expect(html).toContain('Cama A&lt;img');
		expect(html).toContain('Cama B');
		expect(html).toContain('Cama 1');
		expect(html).toContain('Normal</span>');
		expect(html).toContain('Colchón</span>');
		expect(html.match(/background:#dcfce7/g)).toHaveLength(1);
		expect(html.match(/background:#ede9fe/g)).toHaveLength(1);
		// A type outside the palette still gets a neutral color, never its own text.
		expect(html).toContain('background:#f3f4f6');
	});

	it('a house with no beds still prints its name and the legend', () => {
		const html = buildBedMapPrintHtml(house({ beds: [] }));

		expect(html).toContain('<h1');
		expect(html).not.toContain('Hab.');
	});

	it('the component prints through the builder, not a string of its own', () => {
		const source = readFileSync(join(__dirname, '..', '..', 'components', 'HouseBedMap.vue'), 'utf-8');

		expect(source).toContain('win.document.write(buildBedMapPrintHtml(house))');
		expect(source).not.toMatch(/document\.write\(`/);
	});

	it('a missing name does not throw', () => {
		expect(() => buildBedMapPrintHtml({ name: null, beds: null } as any)).not.toThrow();
	});
});
