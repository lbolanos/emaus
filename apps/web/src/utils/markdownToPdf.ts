import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { marked, type Token, type Tokens } from 'marked';
import { SYMBOL_RUN, toPdfText } from './pdfSymbols';

/**
 * Genera el PDF de un documento de preparación **en el navegador**, con panel
 * de marcadores.
 *
 * Por qué aquí y no en el servidor: Chrome headless llega a 345MB de pico
 * (medido) y el Lightsail de producción tiene ~400MB libres — un render
 * concurrente con cualquier otra cosa se lleva el API por delante. jsPDF ya
 * estaba en el bundle y su API `outline` genera bookmarks reales, así que el
 * PDF sale de la máquina del usuario, que memoria tiene de sobra.
 *
 * No se reusa la hoja CSS de `@repo/utils` (esa sigue sirviendo al diálogo de
 * impresión del navegador): aquí se dibuja con la API de jsPDF, replicando el
 * mismo diseño del .docx original. Las fuentes son las estándar del PDF
 * (Times/Helvetica) en vez de Cambria/Calibri: embeber los clones libres
 * costaba 2.7MB de base64, y estas cubren los acentos y símbolos del español.
 */

// Paleta del .docx original (word/styles.xml)
const NAVY: [number, number, number] = [0x16, 0x36, 0x5c];
const BLUE: [number, number, number] = [0x00, 0x20, 0x60];
const STEEL: [number, number, number] = [0x4f, 0x81, 0xbd];
const SLATE: [number, number, number] = [0x36, 0x5f, 0x91];
const MIST: [number, number, number] = [0xdc, 0xe6, 0xf1];
const TEAL: [number, number, number] = [0x21, 0x58, 0x68];
const INK: [number, number, number] = [0x1f, 0x23, 0x28];
const GRAY: [number, number, number] = [0x7f, 0x7f, 0x7f];

// A4 en mm
const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN_X = 16;
const MARGIN_TOP = 24;
const MARGIN_BOTTOM = 18;
const CONTENT_W = PAGE_W - MARGIN_X * 2;

const SERIF = 'times';
const SANS = 'helvetica';

/** For what is drawn as plain text, without `writeRich`: titles and tables. */
function plainText(text: string): string {
	return toPdfText(text).replace(/\s+/g, ' ').trim();
}

export type { Piece };

export interface PdfDocumentInput {
	title: string;
	/** Contexto a la izquierda del encabezado: parroquia. */
	subtitle?: string;
	/** Preparación y fecha, a la derecha. Admite dos líneas con `\n`. */
	meta?: string;
	/** Markdown YA resuelto — nunca la plantilla con `{...}` sin sustituir. */
	markdown: string;
	/**
	 * Interlineado holgado para documentos cortos que se leen en papel. Las
	 * preparaciones lo dejan apagado: su interlineado sale de los `.docx`.
	 */
	relaxedLeading?: boolean;
	/** Bloque de firma al pie, con hueco real para firmar. */
	signature?: { intro?: string; label: string; dateLine?: boolean };
	/** Logo sobre el título, como en la hoja A4 del navegador. */
	logoUrl?: string;
}

/**
 * Misma proporción que el `body.relaxed` de la hoja A4 (1.55 sobre el 1.42
 * normal), para que las dos rutas de PDF no divergan.
 */
const RELAXED_LEADING = 1.09;

interface Ctx {
	doc: jsPDF;
	y: number;
	/** Títulos recogidos para el outline, con la página en la que caen. */
	bookmarks: Array<{ level: number; text: string; page: number }>;
	/**
	 * Multiplicador del interlineado. 1 reproduce el `.docx` de las
	 * preparaciones; la carta al párroco lo sube para leerse mejor en papel.
	 */
	leading: number;
}

/** Trozo de texto con su estilo, para componer párrafos con negritas. */
interface Piece {
	text: string;
	bold?: boolean;
	italic?: boolean;
}

function setFont(doc: jsPDF, family: string, bold = false, italic = false) {
	const style = bold && italic ? 'bolditalic' : bold ? 'bold' : italic ? 'italic' : 'normal';
	doc.setFont(family, style);
}

/** Aplana los tokens inline de marked a trozos con estilo. */
export function flattenInline(tokens: Token[] | undefined, inherited: Piece = { text: '' }): Piece[] {
	const out: Piece[] = [];
	for (const token of tokens ?? []) {
		const t = token as Tokens.Generic;
		switch (t.type) {
			case 'strong':
				out.push(...flattenInline(t.tokens, { ...inherited, bold: true }));
				break;
			case 'em':
				out.push(...flattenInline(t.tokens, { ...inherited, italic: true }));
				break;
			case 'link':
			case 'del':
				out.push(...flattenInline(t.tokens, inherited));
				break;
			case 'br':
				out.push({ ...inherited, text: '\n' });
				break;
			case 'codespan':
			case 'text':
			case 'escape':
				out.push({ ...inherited, text: (t as Tokens.Text).text ?? '' });
				break;
			default:
				if ((t as Tokens.Text).text) out.push({ ...inherited, text: (t as Tokens.Text).text });
		}
	}
	return out;
}

interface SymbolImage {
	dataUrl: string;
	/** In ems, like the height (`SYMBOL_HEIGHT`). */
	width: number;
}

const SYMBOL_HEIGHT = 1.3;
const symbolImages = new Map<string, SymbolImage | null>();

/** Draws a run of symbols with the browser's own fonts. Null if it has no canvas or nothing to show. */
function symbolImage(text: string, color: [number, number, number]): SymbolImage | null {
	const key = `${text}|${color.join()}`;
	const cached = symbolImages.get(key);
	if (cached !== undefined) return cached;

	const em = 96;
	const font = `${em}px sans-serif`;
	const canvas = document.createElement('canvas');
	const context = canvas.getContext('2d');
	let image: SymbolImage | null = null;
	if (context) {
		context.font = font;
		const width = Math.ceil(context.measureText(text).width);
		if (width > 0) {
			canvas.width = width;
			canvas.height = em * SYMBOL_HEIGHT;
			// Resizing the canvas resets its context
			context.font = font;
			context.fillStyle = `rgb(${color.join(',')})`;
			context.fillText(text, 0, em);
			image = { dataUrl: canvas.toDataURL('image/png'), width: width / em };
		}
	}
	symbolImages.set(key, image);
	return image;
}

/** Font size in points → one em in mm. */
const emInMm = (size: number) => (size * 25.4) / 72;

function pieceWidth(doc: jsPDF, piece: Piece, family: string, size: number): number {
	setFont(doc, family, piece.bold, piece.italic);
	doc.setFontSize(size);
	return doc.getTextWidth(piece.text);
}

function ensureSpace(ctx: Ctx, needed: number) {
	if (ctx.y + needed <= PAGE_H - MARGIN_BOTTOM) return;
	ctx.doc.addPage();
	ctx.y = MARGIN_TOP;
}

/**
 * Unidad de composición: una palabra con su estilo y si iba precedida de un
 * espacio en el original.
 */
export interface TextUnit extends Piece {
	spaceBefore: boolean;
	newline?: boolean;
	/** Characters the PDF fonts do not have: drawn as an image. */
	symbol?: boolean;
}

/**
 * Parte los trozos en palabras conservando dónde había espacios.
 *
 * El `spaceBefore` es la razón de ser de todo esto: al partir por palabras se
 * pierde si dos trozos con distinto estilo iban pegados, y `**SERVIR**?`
 * acababa impreso como `SERVIR ?`.
 */
export function toUnits(pieces: Piece[], forceItalic?: boolean): TextUnit[] {
	const units: TextUnit[] = [];
	let pendingSpace = false;
	for (const piece of pieces) {
		for (const chunk of piece.text.split(/(\n|\s+)/)) {
			if (chunk === '') continue;
			if (chunk === '\n') {
				units.push({ ...piece, text: '', spaceBefore: false, newline: true });
				pendingSpace = false;
				continue;
			}
			if (/^\s+$/.test(chunk)) {
				pendingSpace = true;
				continue;
			}
			// The odd positions of a split with a capture group are the matches
			chunk.split(SYMBOL_RUN).forEach((text, i) => {
				if (!text) return;
				units.push({
					...piece,
					italic: piece.italic || forceItalic,
					text,
					spaceBefore: pendingSpace,
					...(i % 2 === 1 && { symbol: true }),
				});
				pendingSpace = false;
			});
		}
	}
	return units;
}

/**
 * Escribe texto con estilos mezclados, partiendo por palabras. jsPDF no tiene
 * layout de texto enriquecido, así que el ajuste de línea se hace a mano.
 */
function writeRich(
	ctx: Ctx,
	pieces: Piece[],
	opts: {
		family?: string;
		size?: number;
		color?: [number, number, number];
		lineHeight?: number;
		indent?: number;
		width?: number;
		/** Fuerza cursiva en todo el bloque (citas y oraciones). */
		italic?: boolean;
		/** Solo calcula el alto: no dibuja ni añade páginas. */
		measureOnly?: boolean;
	} = {},
): number {
	const { doc } = ctx;
	const family = opts.family ?? SANS;
	const size = opts.size ?? 10.5;
	const lineHeight = (opts.lineHeight ?? size * 0.42) * ctx.leading;
	const indent = opts.indent ?? 0;
	const maxWidth = opts.width ?? CONTENT_W - indent;
	const color = opts.color ?? INK;
	const startY = ctx.y;

	const units = toUnits(pieces, opts.italic);

	let line: TextUnit[] = [];
	let lineWidth = 0;
	const spaceWidth = () => {
		setFont(doc, family, false, false);
		doc.setFontSize(size);
		return doc.getTextWidth(' ');
	};

	const unitWidth = (unit: TextUnit) =>
		unit.symbol
			? (symbolImage(unit.text, color)?.width ?? 0) * emInMm(size)
			: pieceWidth(doc, unit, family, size);

	const flush = () => {
		if (!line.length) {
			ctx.y += lineHeight;
			return;
		}
		if (opts.measureOnly) {
			ctx.y += lineHeight;
			line = [];
			lineWidth = 0;
			return;
		}
		ensureSpace(ctx, lineHeight);
		let x = MARGIN_X + indent;
		doc.setTextColor(...color);
		line.forEach((unit, i) => {
			if (i > 0 && unit.spaceBefore) x += spaceWidth();
			if (unit.symbol) {
				const image = symbolImage(unit.text, color);
				const em = emInMm(size);
				if (image) doc.addImage(image.dataUrl, 'PNG', x, ctx.y - em, image.width * em, SYMBOL_HEIGHT * em);
				x += unitWidth(unit);
				return;
			}
			setFont(doc, family, unit.bold, unit.italic);
			doc.setFontSize(size);
			doc.text(unit.text, x, ctx.y);
			x += doc.getTextWidth(unit.text);
		});
		ctx.y += lineHeight;
		line = [];
		lineWidth = 0;
	};

	for (const unit of units) {
		if (unit.newline) {
			flush();
			continue;
		}
		const w = unitWidth(unit);
		const gap = line.length && unit.spaceBefore ? spaceWidth() : 0;
		if (lineWidth + gap + w > maxWidth && line.length) {
			flush();
			line.push({ ...unit, spaceBefore: false });
			lineWidth = w;
			continue;
		}
		line.push(unit);
		lineWidth += gap + w;
	}
	const before = startY;
	flush();
	return ctx.y - before;
}

/**
 * Simulated small caps: jsPDF has none. Places one character after another and
 * returns the total width; `draw` gets each one with its offset.
 */
function layoutSmallCaps(
	doc: jsPDF,
	text: string,
	size: number,
	draw?: (glyph: string, offset: number) => void,
): number {
	setFont(doc, SERIF, true);
	let width = 0;
	for (const ch of text) {
		const isLower = ch !== ch.toUpperCase() && ch === ch.toLowerCase();
		doc.setFontSize(isLower ? size * 0.82 : size);
		const glyph = isLower ? ch.toUpperCase() : ch;
		draw?.(glyph, width);
		width += doc.getTextWidth(glyph);
	}
	return width;
}

/** Splits a small-caps text into lines that fit between the margins. */
function wrapSmallCaps(doc: jsPDF, text: string, size: number): string[] {
	const lines: string[] = [];
	for (const word of text.split(' ')) {
		const last = lines.length - 1;
		const candidate = last < 0 ? word : `${lines[last]} ${word}`;
		if (last >= 0 && layoutSmallCaps(doc, candidate, size) <= CONTENT_W) lines[last] = candidate;
		else lines.push(word);
	}
	return lines;
}

function drawHeading(ctx: Ctx, token: Tokens.Heading) {
	const { doc } = ctx;
	const text = plainText(
		flattenInline(token.tokens)
			.map((p) => p.text)
			.join(' '),
	);
	if (!text) return;

	const size = token.depth <= 1 ? 15 : token.depth === 2 ? 12.5 : 11;
	const color = token.depth <= 1 ? NAVY : token.depth === 2 ? BLUE : SLATE;

	const lines = wrapSmallCaps(doc, text, size);
	const lineHeight = size * 0.42 * ctx.leading;
	// The lines after the first one, so that a page break never splits a heading
	const extra = (lines.length - 1) * lineHeight;

	ensureSpace(ctx, size * 0.7 + 6 + extra);
	ctx.y += token.depth === 1 ? 3 : 5;
	ensureSpace(ctx, size * 0.7 + 4 + extra);

	doc.setTextColor(...color);
	lines.forEach((line, i) => {
		layoutSmallCaps(doc, line, size, (glyph, offset) => {
			doc.text(glyph, MARGIN_X + offset, ctx.y + i * lineHeight);
		});
	});
	ctx.y += extra + 1.6;
	if (token.depth <= 2) {
		doc.setDrawColor(...(token.depth === 1 ? STEEL : MIST));
		doc.setLineWidth(token.depth === 1 ? 0.5 : 0.25);
		doc.line(MARGIN_X, ctx.y, PAGE_W - MARGIN_X, ctx.y);
	}
	ctx.y += 3.4;

	ctx.bookmarks.push({
		level: token.depth,
		text,
		page: doc.getCurrentPageInfo().pageNumber,
	});
}

/** Rótulos tipo "Tema:" / "Objetivo:" → sangría francesa, como el .docx. */
const LABEL_COL = 30;

function drawParagraph(ctx: Ctx, token: Tokens.Paragraph) {
	const pieces = flattenInline(token.tokens);
	if (!pieces.length) return;

	const first = pieces[0];
	const label = first.bold ? plainText(first.text) : '';
	const restText = pieces
		.slice(1)
		.map((p) => p.text)
		.join('')
		.trim();
	const isLabeled =
		!!label && label.length <= 24 && (/[:：]$/.test(label) || /^[:：]/.test(restText));

	if (isLabeled) {
		ensureSpace(ctx, 5);
		setFont(ctx.doc, SANS, true);
		ctx.doc.setFontSize(10.5);
		ctx.doc.setTextColor(...BLUE);
		ctx.doc.text(/[:：]$/.test(label) ? label : `${label}:`, MARGIN_X, ctx.y);
		const rest = pieces.slice(1);
		if (rest.length) rest[0] = { ...rest[0], text: rest[0].text.replace(/^\s*[:：]\s*/, '') };
		// Mismo renglón que el rótulo, indentado a su columna.
		writeRich(ctx, rest, { indent: LABEL_COL, width: CONTENT_W - LABEL_COL });
		ctx.y += 1.6;
		return;
	}

	writeRich(ctx, pieces);
	ctx.y += 1.8;
}

/** Token inline que no aporta texto: sobra al partir un bloque por imágenes. */
function isBlankInline(token: Token): boolean {
	if (token.type === 'br') return true;
	if (token.type !== 'text' && token.type !== 'escape') return false;
	return !((token as Tokens.Text).text ?? '').trim();
}

/**
 * Recorta los blancos de los extremos de un tramo inline.
 *
 * Sin esto, el tramo que sigue a una imagen empieza por el salto de línea que
 * la separaba del texto: `writeRich` abre un renglón vacío y, peor, el rótulo
 * (`Tema:`) deja de ser el primer trozo y pierde su sangría francesa.
 */
function trimInline(tokens: Token[]): Token[] {
	let start = 0;
	let end = tokens.length;
	while (start < end && isBlankInline(tokens[start])) start++;
	while (end > start && isBlankInline(tokens[end - 1])) end--;
	const out = tokens.slice(start, end);
	if (!out.length) return out;
	// `escape` cuenta como texto igual que en `isBlankInline`: si uno de los dos
	// mira un tipo que el otro ignora, un extremo se queda sin recortar.
	const trimmable = (token: Token) => token.type === 'text' || token.type === 'escape';
	const first = out[0] as Tokens.Text;
	if (trimmable(first)) out[0] = { ...first, text: first.text.replace(/^\s+/, '') } as Token;
	const last = out[out.length - 1] as Tokens.Text;
	if (trimmable(last)) {
		out[out.length - 1] = { ...last, text: last.text.replace(/\s+$/, '') } as Token;
	}
	return out;
}

/** Separa las imágenes de un tramo inline; el resto queda para escribir. */
function splitImages(tokens: Token[]): { images: string[]; text: Token[] } {
	const images: string[] = [];
	const text: Token[] = [];
	for (const token of tokens) {
		if (token.type === 'image') images.push((token as Tokens.Image).href);
		else text.push(token);
	}
	return { images, text };
}

/**
 * Párrafo que puede llevar imágenes intercaladas con el texto.
 *
 * En los documentos convertidos del .docx la ilustración va pegada al texto
 * sin línea en blanco de por medio, así que marked la mete DENTRO del párrafo
 * y no como bloque propio. Antes solo se dibujaba el párrafo que era
 * exclusivamente una imagen: las otras nueve de las plantillas desaparecían
 * sin dejar rastro, porque `flattenInline` descarta el token `image` (su
 * único texto es el `alt`, que en estos documentos está vacío). Se parte el
 * párrafo en tramos y se dibuja cada uno en su orden.
 */
async function drawParagraphBlock(ctx: Ctx, token: Tokens.Paragraph) {
	let run: Token[] = [];
	const flushRun = () => {
		const inline = trimInline(run);
		run = [];
		if (inline.length) drawParagraph(ctx, { ...token, tokens: inline });
	};

	for (const child of token.tokens ?? []) {
		if (child.type === 'image') {
			flushRun();
			await drawImage(ctx, (child as Tokens.Image).href);
			continue;
		}
		run.push(child);
	}
	flushRun();
}

/**
 * Encabezado que puede llevar una imagen. `## ![](…)` existe en la 3ª
 * preparación: el texto resultante era vacío y `drawHeading` se iba de largo,
 * perdiendo la imagen y el encabezado enteros.
 *
 * Solo distingue "antes del texto" y "después del texto": un encabezado con dos
 * imágenes y texto entre medias las dibujaría las dos al final. No se afina más
 * a propósito — respetar ese orden obligaría a partir el encabezado en varios,
 * que tipográficamente es peor que el caso que arregla.
 */
async function drawHeadingBlock(ctx: Ctx, token: Tokens.Heading) {
	const before: string[] = [];
	const after: string[] = [];
	const inline: Token[] = [];
	let hasText = false;

	for (const child of token.tokens ?? []) {
		if (child.type === 'image') {
			(hasText ? after : before).push((child as Tokens.Image).href);
			continue;
		}
		inline.push(child);
		if (!isBlankInline(child)) hasText = true;
	}

	for (const href of before) await drawImage(ctx, href);
	// Sin texto no hay encabezado que pintar: `drawHeading` ya se sale solo.
	drawHeading(ctx, { ...token, tokens: trimInline(inline) });
	for (const href of after) await drawImage(ctx, href);
}

/**
 * Lista. Un ítem también puede llevar imágenes —el editor in-app deja escribir
 * `- ![](…) texto`— y `flattenInline` las tira igual que en un párrafo, así que
 * se sacan aparte y se dibujan bajo el texto del ítem.
 */
async function drawList(ctx: Ctx, token: Tokens.List) {
	for (const [index, item] of token.items.entries()) {
		const bullet = token.ordered ? `${(Number(token.start) || 1) + index}.` : '•';
		ensureSpace(ctx, 5);
		setFont(ctx.doc, SANS, false);
		ctx.doc.setFontSize(10.5);
		ctx.doc.setTextColor(...STEEL);
		ctx.doc.text(bullet, MARGIN_X + 2, ctx.y);
		const inline = (item.tokens ?? []).flatMap((t) =>
			t.type === 'text' || t.type === 'paragraph' ? ((t as Tokens.Text).tokens ?? [t]) : [t],
		) as Token[];
		const { images, text } = splitImages(inline);
		writeRich(ctx, flattenInline(text), { indent: 7, width: CONTENT_W - 7 });
		for (const href of images) await drawImage(ctx, href);
		ctx.y += 0.8;
	}
	ctx.y += 1.6;
}

async function drawBlockquote(ctx: Ctx, token: Tokens.Blockquote) {
	const { doc } = ctx;
	const paragraphs = (token.tokens ?? []).filter((t) => t.type === 'paragraph');
	// Las imágenes de la cita van DEBAJO del recuadro: meterlas dentro obligaría
	// a que la medición previa —que es lo que decide el alto del fondo— las
	// tuviera en cuenta, y esa medición corre antes de saber cuánto ocupan.
	const quoteImages = paragraphs.flatMap(
		(child) => splitImages((child as Tokens.Paragraph).tokens ?? []).images,
	);
	const quoteOpts = { color: TEAL, italic: true, indent: 7, width: CONTENT_W - 11 } as const;

	// Medir antes de pintar: el fondo tiene que ir DEBAJO del texto, así que
	// hay que conocer el alto sin haber escrito nada todavía.
	const probe: Ctx = { doc, y: 0, bookmarks: [], leading: ctx.leading };
	for (const child of paragraphs) {
		writeRich(probe, flattenInline((child as Tokens.Paragraph).tokens), {
			...quoteOpts,
			measureOnly: true,
		});
		probe.y += 1.4;
	}
	const inner = probe.y;
	const boxHeight = inner + 5;

	// El fondo solo se pinta si la cita cabe en lo que queda de página. Si no,
	// se deja fluir y partir: forzarla entera a la hoja siguiente dejaba medio
	// folio en blanco, y pintar el fondo a caballo entre dos páginas sale mal.
	const fits = ctx.y + boxHeight <= PAGE_H - MARGIN_BOTTOM;
	const top = ctx.y - 1.5;
	if (fits) {
		doc.setFillColor(0xf5, 0xf8, 0xfc);
		doc.rect(MARGIN_X, top, CONTENT_W, boxHeight, 'F');
		doc.setFillColor(...STEEL);
		doc.rect(MARGIN_X, top, 1.1, boxHeight, 'F');
	}

	ctx.y += 2.4;
	for (const child of paragraphs) {
		writeRich(ctx, flattenInline((child as Tokens.Paragraph).tokens), quoteOpts);
		ctx.y += 1.4;
	}
	ctx.y = fits ? top + boxHeight + 3 : ctx.y + 2;
	for (const href of quoteImages) await drawImage(ctx, href);
}

function drawTable(ctx: Ctx, token: Tokens.Table) {
	const head = [token.header.map((cell) => plainText(cell.text))];
	const body = token.rows.map((row) => row.map((cell) => plainText(cell.text)));

	autoTable(ctx.doc, {
		head,
		body,
		startY: ctx.y + 1,
		margin: { left: MARGIN_X, right: MARGIN_X, top: MARGIN_TOP, bottom: MARGIN_BOTTOM },
		theme: 'grid',
		styles: { font: SANS, fontSize: 9, cellPadding: 1.8, textColor: INK, lineColor: [0xb8, 0xcc, 0xe4] },
		headStyles: { fillColor: STEEL, textColor: 255, fontStyle: 'bold', font: SERIF },
		alternateRowStyles: { fillColor: [0xed, 0xf2, 0xf9] },
		columnStyles: { 0: { halign: 'center', fontStyle: 'bold', textColor: NAVY, cellWidth: 14 } },
	});
	ctx.y = (ctx.doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;
}

async function fetchDataUrl(src: string): Promise<string> {
	const res = await fetch(src);
	const blob = await res.blob();
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = reject;
		reader.readAsDataURL(blob);
	});
}

/**
 * Logo sobre el título, acotado igual que en la hoja A4 del navegador
 * (`header.doc-head img { max-height: 24mm }`), para que las dos rutas de PDF
 * produzcan el mismo papel.
 */
async function drawHeaderLogo(ctx: Ctx, src: string) {
	try {
		const dataUrl = await fetchDataUrl(src);
		const props = ctx.doc.getImageProperties(dataUrl);
		const maxH = 24;
		const maxW = 45;
		let h = maxH;
		let w = (props.width / props.height) * h;
		if (w > maxW) {
			w = maxW;
			h = (props.height / props.width) * w;
		}
		// The title is placed by its baseline and its letters rise about 4mm above
		// it. That room comes from lifting the logo towards the header rule, not
		// from lowering the title: the priest letter already fills its only page.
		ctx.doc.addImage(dataUrl, MARGIN_X + (CONTENT_W - w) / 2, ctx.y - 4, w, h);
		ctx.y += h + 3;
	} catch (err) {
		// Sin logo el documento sigue siendo válido; lo que no vale es tumbarlo.
		console.warn('[markdownToPdf] no se pudo incrustar el logo', src, err);
	}
}

async function drawImage(ctx: Ctx, src: string) {
	try {
		const dataUrl = await fetchDataUrl(src);
		const props = ctx.doc.getImageProperties(dataUrl);
		// Acotada: las ilustraciones del .docx vienen a tamaño natural y si no
		// se comen media página.
		const maxW = Math.min(CONTENT_W, 110);
		const maxH = 95;
		let w = maxW;
		let h = (props.height / props.width) * w;
		if (h > maxH) {
			h = maxH;
			w = (props.width / props.height) * h;
		}
		ensureSpace(ctx, h + 4);
		ctx.doc.addImage(dataUrl, MARGIN_X + (CONTENT_W - w) / 2, ctx.y, w, h);
		ctx.y += h + 4;
	} catch (err) {
		// Una imagen que no carga no debe tumbar el documento entero, pero un
		// catch mudo convierte la pérdida en invisible: así al menos queda en
		// la consola de quien descarga el PDF.
		console.warn('[markdownToPdf] no se pudo incrustar la imagen', src, err);
	}
}

/** Encabezado corrido y pie con numeración, en todas las páginas. */
function paintChrome(doc: jsPDF, input: PdfDocumentInput) {
	const total = doc.getNumberOfPages();
	for (let page = 1; page <= total; page++) {
		doc.setPage(page);

		if (input.subtitle) {
			setFont(doc, SANS, false);
			doc.setFontSize(8);
			doc.setTextColor(...SLATE);
			doc.text(plainText(input.subtitle), MARGIN_X, 13);
		}
		if (input.meta) {
			setFont(doc, SANS, true);
			doc.setFontSize(8);
			doc.setTextColor(...NAVY);
			const lines = input.meta.split('\n');
			lines.forEach((line, i) => {
				doc.text(plainText(line), PAGE_W - MARGIN_X, 11 + i * 3.4, { align: 'right' });
			});
		}
		doc.setDrawColor(...MIST);
		doc.setLineWidth(0.2);
		doc.line(MARGIN_X, 16.5, PAGE_W - MARGIN_X, 16.5);

		setFont(doc, SANS, false);
		doc.setFontSize(8);
		doc.setTextColor(...GRAY);
		doc.text(`Página ${page} de ${total}`, PAGE_W - MARGIN_X, PAGE_H - 10, { align: 'right' });
	}
}

/**
 * Marcadores jerárquicos. `doc.outline.add(parent, título, { pageNumber })`
 * los escribe como `/Outlines` reales del PDF, que es lo que el visor muestra
 * en su panel lateral.
 */
function addBookmarks(doc: jsPDF, input: PdfDocumentInput, bookmarks: Ctx['bookmarks']) {
	const outline = (doc as jsPDF & { outline: { add: (p: unknown, t: string, o: { pageNumber: number }) => unknown } })
		.outline;
	const root = outline.add(null, input.title, { pageNumber: 1 });
	// Un padre por nivel, para colgar los h3 del h2 que los precede.
	const parents: Record<number, unknown> = { 0: root, 1: root };
	for (const mark of bookmarks) {
		const parent = parents[mark.level - 1] ?? root;
		parents[mark.level] = outline.add(parent, mark.text, { pageNumber: mark.page });
	}
}

/**
 * Bloque de firma al pie: rótulo, hueco para firmar, raya y nombre debajo.
 *
 * El hueco va ANTES de la raya para que la firma caiga sobre ella, igual que en
 * la hoja A4 del navegador. Si no queda sitio en la página, salta a la
 * siguiente: una raya de firma partida por el salto no sirve de nada.
 */
function drawSignature(
	ctx: Ctx,
	signature: { intro?: string; label: string; dateLine?: boolean },
) {
	const { doc } = ctx;
	const GAP = 12; // hueco para la firma, en mm
	const needed = GAP + 16;
	if (ctx.y + needed > PAGE_H - MARGIN_BOTTOM) {
		doc.addPage();
		ctx.y = MARGIN_TOP;
	} else {
		ctx.y += 5;
	}

	if (signature.intro) {
		setFont(doc, SANS);
		doc.setFontSize(10.5);
		doc.setTextColor(...INK);
		doc.text(signature.intro, MARGIN_X, ctx.y);
	}

	ctx.y += GAP;
	const lineWidth = CONTENT_W * 0.62;
	doc.setDrawColor(...INK);
	doc.setLineWidth(0.25);
	doc.line(MARGIN_X, ctx.y, MARGIN_X + lineWidth, ctx.y);

	ctx.y += 4.5;
	setFont(doc, SANS, true);
	doc.setTextColor(...NAVY);
	doc.text(signature.label, MARGIN_X, ctx.y);

	if (signature.dateLine) {
		ctx.y += 5.5;
		setFont(doc, SANS);
		doc.setFontSize(9.5);
		doc.setTextColor(...SLATE);
		doc.text('Fecha: ______ / ______ / __________', MARGIN_X, ctx.y);
	}
}

export async function buildPreparationPdf(input: PdfDocumentInput): Promise<Blob> {
	const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
	doc.setProperties({ title: input.title });

	const ctx: Ctx = { doc, y: MARGIN_TOP, bookmarks: [], leading: input.relaxedLeading ? RELAXED_LEADING : 1 };

	if (input.logoUrl) await drawHeaderLogo(ctx, input.logoUrl);

	// Título del documento, centrado en versalitas sobre un filete.
	setFont(doc, SERIF, true);
	doc.setFontSize(16);
	doc.setTextColor(...NAVY);
	doc.text(plainText(input.title), PAGE_W / 2, ctx.y, { align: 'center' });
	ctx.y += 2.4;
	doc.setDrawColor(...STEEL);
	doc.setLineWidth(0.6);
	doc.line(MARGIN_X, ctx.y, PAGE_W - MARGIN_X, ctx.y);
	ctx.y += 6;

	for (const token of marked.lexer(input.markdown ?? '')) {
		switch (token.type) {
			case 'heading':
				await drawHeadingBlock(ctx, token as Tokens.Heading);
				break;
			case 'paragraph':
				await drawParagraphBlock(ctx, token as Tokens.Paragraph);
				break;
			case 'list':
				await drawList(ctx, token as Tokens.List);
				break;
			case 'blockquote':
				await drawBlockquote(ctx, token as Tokens.Blockquote);
				break;
			case 'table':
				drawTable(ctx, token as Tokens.Table);
				break;
			case 'hr':
				ensureSpace(ctx, 6);
				doc.setDrawColor(...MIST);
				doc.setLineWidth(0.2);
				doc.line(MARGIN_X, ctx.y, PAGE_W - MARGIN_X, ctx.y);
				ctx.y += 5;
				break;
			case 'space':
				ctx.y += 1.5;
				break;
			default:
				break;
		}
	}

	if (input.signature) drawSignature(ctx, input.signature);

	paintChrome(doc, input);
	addBookmarks(doc, input, ctx.bookmarks);
	// `/PageMode /UseOutlines`: sin esto el índice existe pero el visor no
	// despliega el panel y nadie lo descubre.
	doc.setDisplayMode(undefined, undefined, 'UseOutlines');
	return doc.output('blob');
}
