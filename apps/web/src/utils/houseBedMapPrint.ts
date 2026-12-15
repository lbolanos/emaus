/**
 * El mapa de camas de una casa como documento para imprimir (ventana que se
 * abre en blanco y se escribe con `document.write`).
 *
 * Todo lo que sale es texto que alguien capturó —nombre de la casa, nombre de
 * piso, número de habitación o de cama— y va escapado: sin eso, un nombre con
 * etiquetas se ejecutaba en esa ventana (ronda 5).
 */
import { floorDisplay } from '@/composables/useFloorLabel';
import { escapeHtml } from '@/utils/tablesPrint';
import type { House, Bed } from '@repo/types';

const BED_TYPE_LABEL: Record<string, string> = {
	normal: 'Normal',
	litera_abajo: 'Litera Inf.',
	litera_arriba: 'Litera Sup.',
	colchon: 'Colchón',
};

/** From the palette only: the raw type never reaches the markup. */
const bedBackground = (type: string) =>
	({
		normal: '#dcfce7',
		litera_abajo: '#fef9c3',
		litera_arriba: '#fed7aa',
		colchon: '#ede9fe',
	}[type] || '#f3f4f6');

const bedTypeLabel = (type: string) => BED_TYPE_LABEL[type] || type;

const byNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function buildBedMapPrintHtml(house: House): string {
	const floors: Record<number, Record<string, Bed[]>> = {};
	for (const bed of house.beds ?? []) {
		const floor = bed.floor || 1;
		const room = bed.roomNumber || '1';
		(floors[floor] ??= {})[room] ??= [];
		floors[floor][room].push(bed);
	}

	const title = escapeHtml(house.name);
	let body = `<h1 style="font-size:18px;margin-bottom:16px">${title}</h1>
  <div style="margin-bottom:20px;padding:10px;border:1px solid #e5e7eb;border-radius:6px;font-size:11px">
    <strong style="display:block;margin-bottom:6px">Leyenda:</strong>
    <div style="display:flex;flex-wrap:wrap;gap:10px">
      <span><span style="display:inline-block;width:10px;height:10px;background:#22c55e;border-radius:2px;margin-right:3px"></span>Normal</span>
      <span><span style="display:inline-block;width:10px;height:10px;background:#eab308;border-radius:2px;margin-right:3px"></span>Litera Inferior</span>
      <span><span style="display:inline-block;width:10px;height:10px;background:#f97316;border-radius:2px;margin-right:3px"></span>Litera Superior</span>
      <span><span style="display:inline-block;width:10px;height:10px;background:#a855f7;border-radius:2px;margin-right:3px"></span>Colchón</span>
      <span style="margin-left:10px"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#dbeafe;border:2px solid #3b82f6;margin-right:3px"></span>Caminante (C)</span>
      <span><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#ffedd5;border:2px solid #f97316;margin-right:3px"></span>Servidor (S)</span>
    </div>
  </div>`;

	for (const floorNumber of Object.keys(floors).map(Number).sort((a, b) => a - b)) {
		const rooms = floors[floorNumber];
		const floorLabel = Object.values(rooms)
			.flat()
			.find((bed) => bed?.floorLabel)?.floorLabel;
		const heading = escapeHtml(floorDisplay(floorNumber, house.floorLabels));
		body += `<div style="margin-bottom:24px">
      <h2 style="font-size:14px;font-weight:bold;border-bottom:2px solid #374151;padding-bottom:4px;margin-bottom:12px">
        ${heading}${floorLabel ? ` — ${escapeHtml(floorLabel)}` : ''}
      </h2>
      <div style="display:flex;flex-wrap:wrap;gap:12px">`;

		for (const roomNumber of Object.keys(rooms).sort(byNumber)) {
			const roomBeds = [...(rooms[roomNumber] ?? [])].sort((a, b) => byNumber(a.bedNumber, b.bedNumber));
			body += `<div style="border:1px solid #d1d5db;border-radius:6px;overflow:hidden;min-width:130px">
        <div style="background:#f3f4f6;padding:4px 8px;font-size:11px;font-weight:600;border-bottom:1px solid #d1d5db">
          Hab. ${escapeHtml(roomNumber)}
        </div>
        <div style="padding:6px;display:flex;flex-direction:column;gap:4px">`;
			for (const bed of roomBeds) {
				const isWalker = bed.defaultUsage === 'caminante';
				body += `<div style="background:${bedBackground(bed.type)};border-radius:4px;padding:4px 6px;font-size:10px">
          <span style="font-weight:600">Cama ${escapeHtml(bed.bedNumber)}</span>
          <span style="color:#6b7280;margin-left:4px">${escapeHtml(bedTypeLabel(bed.type))}</span>
          <span style="float:right;color:${isWalker ? '#1d4ed8' : '#c2410c'};font-weight:600">
            ${isWalker ? 'C' : 'S'}
          </span>
        </div>`;
			}
			body += `</div></div>`;
		}
		body += `</div></div>`;
	}

	return `<!DOCTYPE html><html><head>
    <meta charset="utf-8">
    <title>Mapa de Camas - ${title}</title>
    <style>
      body { font-family: sans-serif; font-size: 12px; color: #111; padding: 20px; margin: 0; }
      @media print { body { padding: 10px; } }
    </style>
  </head><body>${body}</body></html>`;
}
