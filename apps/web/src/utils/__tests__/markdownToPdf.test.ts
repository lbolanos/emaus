import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import jsPDF from 'jspdf';
import { marked } from 'marked';
import { buildPreparationPdf, toUnits, flattenInline } from '../markdownToPdf';

/**
 * El PDF se genera en el navegador con jsPDF: Chrome headless en el servidor
 * costaba 345MB de pico y el Lightsail de producción tiene ~400MB libres.
 *
 * Estos tests miran dos cosas: la composición de texto (donde vivían los bugs
 * reales) y los bytes del PDF resultante, porque el contenido va comprimido y
 * no se puede leer directamente.
 */

const MARKDOWN = `**Tema:** _Amando a Dios a través del Servicio_

## Introducción

¿Qué es **SERVIR**? Servir a todos, al que no agradece.

> Oh Cristo, para poder servirte mejor,
> dame un noble corazón

## Reglamento

### Fechas y horarios

| # | Fecha | Preparación |
| --- | --- | --- |
| 1 | miércoles, 19 de agosto de 2026 · 20:00 | 1ª preparación |
| 2 | miércoles, 26 de agosto de 2026 · 20:00 | 2ª preparación |

- Sólo se permiten 2 faltas.
- Cupo lleno de 54 caminantes.
`;

async function buildRaw(markdown = MARKDOWN, extra: Record<string, unknown> = {}) {
	const blob = await buildPreparationPdf({
		title: '1ª preparación — Servicio',
		subtitle: 'Buen Despacho',
		meta: '1ª preparación\nmiércoles, 19 de agosto de 2026 · 20:00',
		markdown,
		...extra,
	});
	return Buffer.from(await blob.arrayBuffer()).toString('latin1');
}

/** UTF-16BE bien decodificado (Buffer no lo hace de forma nativa). */
function decodeUtf16be(buf: Buffer): string {
	const swapped = Buffer.from(buf);
	for (let i = 0; i + 1 < swapped.length; i += 2) {
		const tmp = swapped[i];
		swapped[i] = swapped[i + 1];
		swapped[i + 1] = tmp;
	}
	return swapped.toString('utf16le');
}

function outlineTitlesDecoded(pdf: string): string[] {
	const out: string[] = [];
	for (const match of pdf.matchAll(/\/Title\s*\(((?:[^()\\]|\\.)*)\)/g)) {
		const raw = Buffer.from(
			match[1].replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\'),
			'latin1',
		);
		out.push(raw[0] === 0xfe && raw[1] === 0xff ? decodeUtf16be(raw.subarray(2)) : raw.toString('latin1'));
	}
	return out;
}

describe('toUnits — composición de texto con estilos mezclados', () => {
	const pieces = (md: string) => flattenInline((marked.lexer(md)[0] as never as { tokens: never[] }).tokens);

	it('recuerda si había espacio entre trozos de distinto estilo', () => {
		// Regresión: "**SERVIR**?" salía impreso como "SERVIR ?".
		const units = toUnits(pieces('¿Qué es **SERVIR**?'));
		const servir = units.findIndex((u) => u.text === 'SERVIR?');
		// marked une el signo al trozo siguiente; lo que importa es que ninguna
		// unidad quede marcada con un espacio que no existía.
		const texts = units.map((u) => `${u.spaceBefore ? ' ' : ''}${u.text}`).join('');
		expect(texts).toBe('¿Qué es SERVIR?');
		expect(servir === -1 || units[servir].spaceBefore === false).toBe(true);
	});

	it('conserva los espacios que sí existían', () => {
		const units = toUnits(pieces('Amando a **Dios** a través del Servicio'));
		expect(units.map((u) => `${u.spaceBefore ? ' ' : ''}${u.text}`).join('')).toBe(
			'Amando a Dios a través del Servicio',
		);
	});

	it('marca en negrita solo el trozo que lo lleva', () => {
		const units = toUnits(pieces('normal **fuerte** normal'));
		expect(units.find((u) => u.text === 'fuerte')?.bold).toBe(true);
		expect(units.find((u) => u.text === 'normal')?.bold).toBeFalsy();
	});

	it('el italic forzado (citas) no pisa el resto de estilos', () => {
		const units = toUnits(pieces('cita con **énfasis**'), true);
		expect(units.every((u) => u.italic)).toBe(true);
		expect(units.find((u) => u.text === 'énfasis')?.bold).toBe(true);
	});

	it('los saltos explícitos viajan como unidad propia', () => {
		const units = toUnits([{ text: 'uno\ndos' }]);
		expect(units.map((u) => (u.newline ? '\\n' : u.text))).toEqual(['uno', '\\n', 'dos']);
	});
});

describe('buildPreparationPdf', () => {
	it('produce un PDF válido y con peso real', async () => {
		const pdf = await buildRaw();
		expect(pdf.startsWith('%PDF-')).toBe(true);
		expect(pdf).toContain('%%EOF');
		expect(pdf.length).toBeGreaterThan(3000);
	});

	it('incluye los marcadores con los títulos del documento', async () => {
		const titles = outlineTitlesDecoded(await buildRaw());
		expect(titles).toContain('Introducción');
		expect(titles).toContain('Reglamento');
		expect(titles).toContain('Fechas y horarios');
	});

	it('los títulos con acentos y guiones conservan sus espacios', async () => {
		// El bug del BOM: sin él, un visor lee UTF-16 como PDFDocEncoding y las
		// palabras salen pegadas ("1ªpreparación—Servicio").
		const titles = outlineTitlesDecoded(await buildRaw());
		const conAcentos = titles.find((t) => t.includes('preparación'));
		expect(conAcentos).toBe('1ª preparación — Servicio');
	});

	it('marca el documento para que el panel de marcadores se abra solo', async () => {
		const pdf = await buildRaw();
		expect(pdf).toContain('/PageMode');
		expect(pdf).toContain('/UseOutlines');
	});

	it('pagina un documento largo y numera las páginas', async () => {
		const largo = `${MARKDOWN}\n\n${'Un párrafo de relleno bastante largo. '.repeat(200)}`;
		const pdf = await buildRaw(largo);
		const pages = [...pdf.matchAll(/\/Type\s*\/Page[^s]/g)].length;
		expect(pages).toBeGreaterThan(1);
	});

	it('no se rompe sin markdown ni encabezado', async () => {
		const blob = await buildPreparationPdf({ title: 'Vacío', markdown: '' });
		expect(blob.size).toBeGreaterThan(0);
	});

	it('tolera una imagen que no se puede cargar', async () => {
		// En el navegador es un fetch; si falla, el documento debe salir igual.
		const blob = await buildPreparationPdf({
			title: 'Con imagen',
			markdown: '![x](/preparation-assets/no-existe/img.png)\n\nTexto después.',
		});
		expect(blob.size).toBeGreaterThan(0);
	});
});

/**
 * Imágenes: en los documentos convertidos del .docx la ilustración va pegada
 * al texto sin línea en blanco, así que marked la mete DENTRO del párrafo (o
 * del encabezado) en vez de dejarla como bloque propio. Cuando solo se
 * dibujaba el párrafo que era exclusivamente una imagen, 9 de las 13 de las
 * plantillas no llegaban al PDF.
 */
describe('buildPreparationPdf — imágenes intercaladas', () => {
	// Cuatro PNG 1x1 DISTINTOS, y sin canal alfa: jsPDF reutiliza un mismo
	// XObject para dos imágenes idénticas (y añade uno extra para la máscara
	// de las que llevan alfa), así que con un único PNG el conteo mentiría.
	const PNGS = [
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC',
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4/58BAAT/Af9dfQKHAAAAAElFTkSuQmCC',
	];

	beforeEach(() => {
		vi.stubGlobal('fetch', async (src: string) => {
			const match = /^\/preparation-assets\/demo\/image(\d)\.png$/.exec(String(src));
			if (!match) throw new Error(`404 ${src}`);
			const bytes = Uint8Array.from(atob(PNGS[Number(match[1]) - 1]), (c) => c.charCodeAt(0));
			return {
				blob: async () => new Blob([bytes], { type: 'image/png' }),
			} as unknown as Response;
		});
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	const countImages = (pdf: string) => [...pdf.matchAll(/\/Subtype\s*\/Image/g)].length;
	const img = (n: number) => `![](/preparation-assets/demo/image${n}.png)`;

	it('incrusta la aislada, la pegada al texto y la del encabezado', async () => {
		const pdf = await buildRaw(
			[
				img(1), // bloque propio
				'',
				`${img(2)}\n**Tema:** El servicio`, // pegada al párrafo siguiente
				'',
				`Un texto cualquiera.\n${img(3)}`, // pegada al párrafo anterior
				'',
				`## ${img(4)}`, // dentro del encabezado
				'',
				'Lecturas',
			].join('\n'),
		);
		expect(countImages(pdf)).toBe(4);
	});

	it('el encabezado que solo lleva imagen no deja un marcador vacío', async () => {
		const titles = outlineTitlesDecoded(await buildRaw(`## ${img(1)}\n\nLecturas`));
		// El título del documento sale dos veces (metadatos + raíz del outline).
		expect([...new Set(titles)]).toEqual(['1ª preparación — Servicio']);
	});

	it('el encabezado con texto e imagen conserva su marcador', async () => {
		const titles = outlineTitlesDecoded(await buildRaw(`## ${img(1)} Lecturas`));
		expect(titles).toContain('Lecturas');
	});

	// El editor in-app deja escribir markdown libre, así que la imagen puede caer
	// en una lista o en una cita. Ahí `flattenInline` la tira igual que en un
	// párrafo: mismo bug, otro tipo de bloque.
	it('también incrusta las de una lista y las de una cita', async () => {
		const pdf = await buildRaw(
			[`- ${img(1)} primer punto`, '- segundo punto', '', `> ${img(2)} una cita`].join('\n'),
		);
		expect(countImages(pdf)).toBe(2);
	});
});

/**
 * Where things land on the page. The content stream is compressed, so these
 * record what is asked of jsPDF: every text and every image, with its position.
 */
describe('buildPreparationPdf — layout', () => {
	const RIGHT_EDGE = 210 - 16;
	const BOTTOM_EDGE = 297 - 18;
	const HEADER_RULE = 16.5;
	const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
	const LONG_HEADING =
		'Cómo acompañar a los caminantes durante el fin de semana del retiro sin perder de vista el horario';

	interface DrawnText {
		text: string;
		font: string;
		x: number;
		y: number;
		right: number;
		page: number;
	}
	let texts: DrawnText[];
	let images: Array<{ left: number; right: number; top: number; bottom: number }>;

	// `text` lives on each document, not on the prototype: this hook runs on creation.
	const events = (jsPDF.API as unknown as { events: unknown[] }).events;
	const recorder = [
		'initialized',
		function (this: jsPDF) {
			const { text, addImage } = this as unknown as Record<string, (...args: unknown[]) => unknown>;
			Object.assign(this, {
				text: (value: string | string[], x: number, y: number, ...rest: unknown[]) => {
					texts.push({
						text: String(value),
						font: this.getFont().fontName,
						x,
						y,
						right: x + this.getTextWidth(String(value)),
						page: this.getCurrentPageInfo().pageNumber,
					});
					return text.call(this, value, x, y, ...rest);
				},
				addImage: (...args: unknown[]) => {
					// (data, [format,] x, y, width, height)
					const [x, y, width, height] = args.filter((arg) => typeof arg === 'number') as number[];
					images.push({ left: x, right: x + width, top: y, bottom: y + height });
					return addImage.apply(this, args);
				},
			});
		},
	];

	beforeEach(() => {
		texts = [];
		images = [];
		events.push(recorder);
		vi.stubGlobal('fetch', async () => {
			const bytes = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
			return { blob: async () => new Blob([bytes], { type: 'image/png' }) } as unknown as Response;
		});
	});
	afterEach(() => {
		events.splice(events.indexOf(recorder), 1);
		vi.unstubAllGlobals();
	});

	/** Headings are drawn letter by letter, in the serif font. */
	const headingLetters = () => texts.filter((t) => t.font === 'times' && t.text.length === 1);
	const baselines = (letters: DrawnText[]) => [...new Set(letters.map((t) => t.y))];

	it.each([1, 2, 3])('wraps a level %i heading that is wider than the page', async (depth) => {
		await buildRaw(`${'#'.repeat(depth)} ${LONG_HEADING}\n\nAfter`);
		const letters = headingLetters();
		expect(Math.max(...letters.map((t) => t.right))).toBeLessThanOrEqual(RIGHT_EDGE);
		expect(baselines(letters).length).toBeGreaterThan(1);
		// No word is lost or cut: only the spaces at the line breaks go away.
		expect(letters.map((t) => t.text).join('').replace(/ /g, '')).toBe(
			LONG_HEADING.toUpperCase().replace(/ /g, ''),
		);
		const after = texts.find((t) => t.text === 'After');
		expect(after?.y).toBeGreaterThan(Math.max(...letters.map((t) => t.y)));
	});

	it('keeps a heading that fits on one line', async () => {
		await buildRaw('## Peticiones previas al retiro');
		expect(baselines(headingLetters())).toHaveLength(1);
	});

	it('never splits a wrapped heading between two pages', async () => {
		const heading = Array(3).fill(LONG_HEADING).join(' ');
		const pages = new Set<number>();
		// One more paragraph each time walks the heading across the page break
		for (let paragraphs = 24; paragraphs <= 36; paragraphs++) {
			texts = [];
			await buildRaw(`${'Relleno\n\n'.repeat(paragraphs)}# ${heading}`);
			const letters = headingLetters();
			expect(new Set(letters.map((t) => t.page)).size).toBe(1);
			expect(Math.max(...letters.map((t) => t.y))).toBeLessThanOrEqual(BOTTOM_EDGE);
			pages.add(letters[0].page);
		}
		expect([...pages]).toEqual([1, 2]);
	});

	it('leaves the logo between the header rule and the title', async () => {
		await buildRaw('Text', { title: 'Solicitud de Apoyo al Párroco', logoUrl: '/logo.png' });
		const title = texts.find((t) => t.text === 'Solicitud de Apoyo al Párroco');
		expect(images).toHaveLength(1);
		expect(images[0].top).toBeGreaterThan(HEADER_RULE + 2);
		// 16pt letters rise 4mm above their baseline
		expect(images[0].bottom).toBeLessThan(title!.y - 4 - 2);
	});

	it('keeps a label and its text together at the end of a page', async () => {
		const pages = new Set<number>();
		for (let paragraphs = 24; paragraphs <= 36; paragraphs++) {
			texts = [];
			await buildRaw(`${'Relleno\n\n'.repeat(paragraphs)}**Obediencia:** Seamos obedientes`);
			const label = texts.find((t) => t.text === 'Obediencia:');
			const first = texts.find((t) => t.text === 'Seamos');
			expect([first?.page, first?.y]).toEqual([label?.page, label?.y]);
			pages.add(label!.page);
		}
		expect([...pages]).toEqual([1, 2]);
	});

	describe('characters the PDF fonts do not have', () => {
		const WIN_ANSI = /^[ -~\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;
		const garbled = () => texts.map((t) => t.text).filter((t) => !WIN_ANSI.test(t));

		/** A canvas where every symbol is as wide as `ems`. */
		const stubCanvas = (ems: number) =>
			vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
				measureText: () => ({ width: 96 * ems }),
				fillText: () => {},
			} as never);
		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('draws them as an image in their place', async () => {
			stubCanvas(1);
			vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(`data:image/png;base64,${PNG}`);
			await buildRaw('**Salmo 103,8** 📖 _“El Señor es compasivo”_');
			expect(garbled()).toEqual([]);
			expect(images).toHaveLength(1);
			const before = texts.find((t) => t.text === '103,8')!;
			const after = texts.find((t) => t.text === '“El')!;
			expect(images[0].left).toBeGreaterThan(before.right);
			expect(images[0].right).toBeLessThan(after.x);
			// On the line of the text, not on another one
			expect(images[0].top).toBeLessThan(before.y);
			expect(images[0].bottom).toBeGreaterThan(before.y);
			expect(images[0].bottom - images[0].top).toBeLessThan(6);
		});

		it('leaves them out, and the text readable, without a canvas', async () => {
			vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
			await buildRaw('🙏🏽 Oremos☀️juntos');
			expect(garbled()).toEqual([]);
			expect(images).toHaveLength(0);
			expect(texts.map((t) => t.text)).toEqual(expect.arrayContaining(['Oremos', 'juntos']));
		});

		it('spells out arrows in tables and drops other symbols from titles and tables', async () => {
			await buildRaw('## 📖 Lecturas\n\n| Día | Ruta |\n| --- | --- |\n| 1 | parroquia → casa 🚌 |', {
				title: 'Guion 🚌',
				meta: '7ª ✨\nmiércoles',
			});
			const drawn = texts.map((t) => t.text);
			expect(garbled()).toEqual([]);
			expect(drawn).toEqual(expect.arrayContaining(['parroquia -> casa', 'Guion', '7ª', 'miércoles']));
			expect(headingLetters().map((t) => t.text).join('')).toBe('LECTURAS');
		});
	});
});
