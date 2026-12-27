---
name: troubleshooting
description: MUST be used cuando el usuario reporta cualquier bug, error o comportamiento inesperado en el proyecto Emaús. Índice maestro de bugs recurrentes con síntoma → causa → fix. Cubre UI congelada (reka-ui), página blanca en Safari iOS, fechas que saltan un día (TZ CDMX), checkbox sin reacción, Set/Map no reactivos, migrations SQLite que borran data silenciosamente, tap-to-assign en móvil, registro que no avanza de paso por el autofill del celular, tests Vue con defineModel, mocks Jest con ESM, tests 403, y más. Triggers — "se congela", "no responde", "página en blanco", "Safari", "iPhone", "fechas saltan", "un día antes", "checkbox no funciona", "no marca", "migration borró", "perdió data", "tap no responde", "no asigna en móvil", "no me deja avanzar", "no avanza el registro", "el botón Siguiente no hace nada", "dice que el teléfono no es número", "test falla", "ReferenceError mock", "Cannot access before initialization", "vue-i18n", "stack overflow", "Maximum call stack", "el switch no se mueve", "seleccionar todos no hace nada", "seleccioné y dice que no seleccioné nada", "el resumen sale vacío", "la foto no sube", "supera los 2MB", "la foto sale cuadrada".
---

# Troubleshooting — bugs recurrentes del proyecto Emaús

Cuando el usuario reporta un problema, primero ubicá el **síntoma** en la tabla, luego saltá a la sección detallada. Cada bug tiene un skill dedicado o sección de `CLAUDE.md` con más profundidad — los enlaces están al final de cada sección.

## Índice por síntoma

| El usuario dice... | Saltá a |
| --- | --- |
| "se congela la UI", "no responde después de cerrar el menú", "tengo que recargar", "pointer-events none" | [#1 reka-ui Dialog/DropdownMenu](#1-reka-ui-dialogdropdownmenu-congela-la-ui) |
| "página en blanco en iPhone/iPad", "Safari crashea", "Maximum call stack" en móvil | [#2 Safari iOS blank page](#2-safari-ios-blank-page) |
| "las fechas salen un día antes", "el picker arranca el día previo", "el min/max del input está mal" | [#3 Timezone CDMX salta un día](#3-timezone-cdmx-salta-un-día) |
| "el checkbox no marca", "el switch no se mueve", "seleccioné y no se seleccionó nada", "seleccionar todos no hace nada" | [#4 Checkbox y Switch de reka-ui ignoran `:checked`](#4-checkbox-y-switch-de-reka-ui-ignoran-checked) |
| "la lista no se actualiza", "el contador no cambia aunque cambien los datos" | [#5 Set/Map en `ref` no son reactivos](#5-setmap-en-ref-no-son-reactivos) |
| "la migration borró data", "se perdieron rows", "tablas hijas vacías" | [#6 SQLite recreate-table cascade](#6-sqlite-recreate-table-borra-data-en-tablas-hijas) |
| "el tap en móvil no asigna", "drag funciona pero tap no", "Chrome DevTools touch falla" | [#7 Tap-to-assign móvil/DevTools](#7-tap-to-assign-no-funciona-en-móvildevtools) |
| "el test falla con ReferenceError" / "Cannot access X before initialization" (backend Jest) | [#8 Jest mock factory con ESM](#8-jest-mock-factory-con-esm-experimental) |
| "el test 403 no se dispara", "el mock de authorization no se usa" | [#9 Tests 403 con ESM + path aliases](#9-tests-de-autorización-403-con-esm--path-aliases) |
| "el test Vue rompe porque Input no tiene min/max" / "defineModel" | [#10 Tests Vue con defineModel](#10-tests-vue-con-componentes-definemodel) |
| "el botón no navega", "click al Button no me lleva a la página", "as=router-link no funciona" | [#11 Button con `as` string ignora componentes Vue](#11-button-con-as-string-ignora-componentes-vue-router-link) |
| "el botón no tiene ícono", "el ícono no aparece", "el componente sale vacío pero no hay error" | [#12 Ícono/componente usado sin importar en `<script setup>`](#12-íconocomponente-usado-sin-importar-en-script-setup) |
| "el tooltip tarda mucho en salir", "demora en aparecer el texto al pasar el mouse" | [#13 Tooltip lento: `title` nativo vs reka-ui](#13-tooltip-lento-title-nativo-vs-reka-ui) |
| "el botón Eliminar/Confirmar sigue deshabilitado aunque escribí el nombre exacto" | [#14 Confirmación por nombre nunca se habilita (whitespace)](#14-confirmación-por-nombre-nunca-se-habilita-whitespace) |
| "no me deja avanzar el registro", "el botón Siguiente no hace nada", "dice que el teléfono no es número pero sí lo es", "llenó todo bien desde el celular y no pasa" | [#15 Caracteres invisibles del autofill móvil](#15-caracteres-invisibles-del-autofill-móvil-bloquean-la-validación) |
| "la suite del API falla en tests que no toqué", "SQLITE_MISUSE / Database handle is closed", "pasa aislado pero falla completo" | [#16 Fallos fantasma por dos jest simultáneos](#16-fallos-fantasma-al-correr-dos-jest-a-la-vez-api) |
| "el test del scroll lock pasa aislado y falla en el archivo completo", "body.style.overflow me da '' cuando acabo de ponerlo en hidden" (Vitest) | [#17 happy-dom: `body.style` se queda pegado tras resetearlo](#17-happy-dom-bodystyle-se-queda-pegado-tras-resetearlo) |
| "compartí el link del retiro por WhatsApp y sale sin título/imagen", "el preview no dice de qué retiro es", "sigue saliendo la tarjeta vieja" | [#18 El preview del enlace no muestra el retiro](#18-el-preview-del-enlace-no-muestra-el-retiro) |
| "el encabezado del PDF sale abajo", "la cabecera se monta encima del texto", "solo sale en la primera página" | [#19 Encabezado con `position: fixed` se pinta al pie](#19-el-encabezado-repetido-con-position-fixed-se-pinta-al-pie-y-tapa-el-texto) |
| "en el PDF hay palabras pegadas", "sale un espacio antes del signo de interrogación", "SERVIR ?" | [#20 Texto con negritas: espacios perdidos o inventados](#20-texto-con-negritas-se-pierden-o-se-inventan-espacios) |
| "la suite falla en tests distintos cada vez", "Maximum call stack size exceeded en un test", "Exceeded timeout of 10000 ms" | [#21 La suite de jest falla en suites distintas cada vez](#21-la-suite-de-jest-falla-en-suites-distintas-cada-vez-sin-tocar-ese-código) |
| "elegí las tallas y el resumen dice que no elegí ninguna", "lo capturé y la pantalla lo muestra vacío", "el reporte sale en cero aunque hay datos", "los caminantes salen con 0 camisetas" | [#22 La pantalla lee un campo legacy que el formulario ya no llena](#22-la-pantalla-lee-un-campo-legacy-que-el-formulario-ya-no-llena) |
| "al dar clic en elegir foto no sale nada", "el botón de subir archivo no hace nada", "en local no funciona pero en prod sí" | [#23 El selector de archivos no abre: la ref quedó vieja por el hot-reload](#23-el-selector-de-archivos-no-abre-la-ref-quedó-vieja-por-el-hot-reload) |
| "no me deja seleccionar el país", "se sale al inicio y pierdo el registro", "en el iPhone se cierra solo", "se queda en Cargando…" | [#24 Un paquete de datos entero en un selector tumba Safari iOS](#24-un-paquete-de-datos-entero-en-un-selector-tumba-safari-ios) |
| "importé el Excel y faltan personas", "subí 140 y salen 108", "el retiro no está abierto para registro público", "cannot start a transaction within a transaction", "hay tres personas en una habitación de dos", "se perdieron las habitaciones que ya había asignado la parroquia", "después del import otra persona amaneció con otro nombre o con otra medicación", "Ya estaban registrados fuera de este retiro", "marqué palancas solicitadas / la beca y al día siguiente aparece en No" | [#25 La importación del Excel pierde gente en silencio](#25-la-importación-del-excel-pierde-gente-en-silencio) |
| "Cannot call trigger on an empty DOMWrapper", "el test no encuentra el thead/la fila", "el selector existe en la app pero no en el test", "el `mount()` me da la tabla vacía" (Vitest) | [#26 La vista montada sigue en el skeleton: falta `flushPromises`](#26-la-vista-montada-sigue-en-el-skeleton-falta-flushpromises) |
| "el test que lee un archivo del repo revienta con ERR_INVALID_URL_SCHEME" | [#27 `import.meta.url` no es una URL file: bajo `src/test/`](#27-importmetaurl-no-es-una-url-file-bajo-srctest) |
| "el PDF no trae las imágenes", "en el Word sí se ven y en el PDF no", "salen solo algunas fotos", "falta el dibujo de la charla" | [#28 El PDF pierde las imágenes que van pegadas al texto](#28-el-pdf-pierde-las-imágenes-que-van-pegadas-al-texto) |
| "salió un error y no hay nada en el log del servidor", "An unexpected error occurred", "se registró desde la computadora porque el celular no lo dejó", "le dio error pero sí quedó registrado" | [#29 El error que no dejó rastro: la petición nunca llegó](#29-el-error-que-no-dejó-rastro-la-petición-nunca-llegó) |
| "en producción sale la clave de traducción en pantalla", "dice serverRegistration.algo.otro en vez del texto", "el test pasa pero el texto sale mal" | [#30 Una clave de i18n inexistente pasa verde en toda la suite](#30-una-clave-de-i18n-inexistente-pasa-verde-en-toda-la-suite) |
| "Jest encountered an unexpected token" apuntando a un import nuestro, "Test suite failed to run" antes de correr nada, "este módulo no tiene ni un test" | [#31 Un módulo con `import.meta` es invisible para Jest](#31-un-módulo-con-importmeta-es-invisible-para-jest--y-su-lógica-nunca-se-prueba) |
| "el contador de arriba no cuadra con la lista", "aquí dice recibidas y allá pendiente", "el total se come registros" | [#32 Un mismo campo con varios criterios](#32-un-mismo-campo-con-varios-criterios-que-se-contradicen) |
| "en el sidebar el item queda marcado como seleccionado al pasar el mouse", "el hover se ve igual que el activo y no se quita al salir" | [#33 El hover deja el item "seleccionado": focus compartido entre mouse y teclado](#33-el-hover-deja-el-item-seleccionado-focus-compartido-entre-mouse-y-teclado) |
| "al ejecutar no se crean los del primer paso", "el paso 1 debería tener 29 en cola", "si está apagada, ¿por qué veo programados?", "veo 58 en programados y ninguna en bandeja", "dupliqué la secuencia y ejecuté" | [#34 Secuencias: paso vencido, pausa y bandeja "vacía"](#34-secuencias-paso-vencido-pausa-y-bandeja-vacía) |
| "el test dice que se llamó una función que este test no llama", "`not.toHaveBeenCalled()` falla con el código bien", "`toHaveBeenCalledTimes(n)` cuenta de más", "pasa aislado con `-t` pero falla en el archivo" (Vitest web) | [#35 Vitest no limpia los mocks entre tests](#35-vitest-no-limpia-los-mocks-entre-tests-not-tohavebeencalled-falla-con-llamadas-de-otro-test) |
| "con mi rol no veo los contactos al editar", "a mí me faltan campos que otro usuario sí ve", "la sección de emergencia no aparece en la ficha", "el coordinador no ve el monto de la beca", "al guardar dice que no tengo permiso para modificar datos de salud" | [#36 Un permiso RBAC recorta campos y el formulario oculta la sección](#36-un-permiso-rbac-recorta-campos-y-el-formulario-oculta-la-sección) |
| "no se pueden subir fotos de más de 5MB", "dice que supera los 2MB", "desde el celular no sube la foto", "la foto sale cortada/cuadrada", "en el recuerdo falta gente de las orillas" | [#37 La foto no sube por tamaño, o sube y sale cortada en cuadrado](#37-la-foto-no-sube-por-tamaño-o-sube-y-sale-cortada-en-cuadrado) |
| "importé miembros de un retiro y salió Request failed with status code 500", "agregué un miembro y dio error 500", "entraron unos sí y otros no", "no me deja importar a un familiar" | [#38 Alta de miembro de comunidad que choca por teléfono](#38-alta-de-miembro-de-comunidad-que-choca-por-teléfono) |
| "veo doble scroll vertical", "hay dos barras de scroll", "la página sigue bajando después del final de la lista" | [#39 Doble barra de scroll: un `<select>` oculto de reka-ui fuera de `<main>`](#39-doble-barra-de-scroll-un-select-oculto-de-reka-ui-fuera-de-main) |
| "la página se recarga sola en bucle", "no puedo abrir /app/help", "la vista parpadea y recarga infinito" | [#40 Bucle infinito de recarga: RouterLink que resuelve ruta con `:id` sin params](#40-bucle-infinito-de-recarga-routerlink-que-resuelve-ruta-con-id-sin-params) |
| "el test de sanitización revienta con un eval de mi script de prueba", "el href javascript: sobrevive al sanitize solo en vitest", "tras subir DOMPurify el `onerror` sobrevive en el test" | [#41 Quirks de happy-dom + DOMPurify en tests de sanitización](#41-quirks-de-happy-dom--dompurify-en-tests-de-sanitización) |
| "al pegar en el editor sale `Can not convert <> to a Fragment`", "el editor de plantillas dejó de pegar tras subir tiptap" | [#42 Dos copias de prosemirror en el editor](#42-dos-copias-de-prosemirror-en-el-editor) |
| "todas las páginas en blanco tras endurecer la CSP", "`EvalError` en el `errorHandler` de Vue", "reportes `script-src blocked=eval` desde el chunk `vendor`", "cambié la cabecera en nginx y el navegador sigue con la vieja" | [#43 CSP sin 'unsafe-eval': vue-i18n y el service worker](#43-csp-sin-unsafe-eval-vue-i18n-y-el-service-worker) |
| "is not a constructor" en un doble, "vi.spyOn() can only spy on a function. Received undefined", contadores que suben tras actualizar Vitest | [#44 Dobles que Vitest 4 rechaza](#44-dobles-que-vitest-4-rechaza) |
| "editar un campo cambió otros", "al guardar volvió a pendiente/activo", "400 `Invalid UUID` con un id que existe", "el esquema de zod se comporta distinto" | [#45 Esquemas de zod 4: defaults, ids y mensajes](#45-esquemas-de-zod-4-defaults-ids-y-mensajes) |

---

## 1. reka-ui Dialog/DropdownMenu congela la UI

**Síntoma**: tras cerrar un `DropdownMenu` que abre un `Dialog`/`AlertDialog`/`Sheet`/`Drawer` de `@repo/ui`, ningún click responde. DevTools muestra `pointer-events: none` u `overflow: hidden` huérfano en `<body>`.

**Causa**: reka-ui (port de Radix) inyecta `pointer-events: none` en `<body>` por unos ms al cerrar un overlay. Si un Dialog abre en ese mismo tick, hereda el body bloqueado.

**Solución estándar** — usar el composable `useRekaDialogFix` (`apps/web/src/composables/useRekaDialogFix.ts`). Encapsula las tres reglas y registra polling automático cada 500ms para auto-reparar estado huérfano:

```ts
import { useRekaDialogFix } from '@/composables/useRekaDialogFix';

const { deferOpen } = useRekaDialogFix();
// Polling + cleanup en unmount registrados automáticamente.
```

```vue
<!-- Regla 1: usar @select + deferOpen, NO @click -->
<DropdownMenuItem @select="deferOpen(() => showXDialog = true)">…</DropdownMenuItem>

<!-- Para handlers que ya hacen trabajo sin args, basta pasar la referencia -->
<DropdownMenuItem @select="deferOpen(openHistoryDialog)">…</DropdownMenuItem>
```

```ts
// Regla 3: confirm/save cierra el dialog ANTES del await pesado
async function confirmX() {
  const ctx = xContext.value;
  showXDialog.value = false;        // ← cerrar primero
  xContext.value = null;
  try { await store.heavyReload(ctx.id); }
  catch (e) { toast({ title: 'Error', variant: 'destructive' }); }
}
```

> **Regla 2** está implementada DENTRO del composable: `restoreBodyOverflow` limpia `overflow`, `paddingRight`, `pointerEvents` y `data-scroll-locked`. No reimplementes saneadores locales — siempre usa el composable.

**Opt-out de polling** (e.g. en tests): `useRekaDialogFix({ poll: false })`.

**Excepción**: si el "dialog" es `<Teleport>` custom (no reka-ui), no aplica. La mayoría de modales del repo son Teleports.

**Auditar el repo**:
```bash
# Patrón A — DropdownMenuItem sin defer que abre Dialog reka-ui
grep -rn 'DropdownMenuItem @click' apps/web/src/ | grep -v 'deferOpen'

# Patrón B — confirm cerrando Dialog en finally tras await
grep -rn -B 8 '} finally {' apps/web/src/views/ | grep -B 6 'Dialog.value = false'

# ¿Vista usa el composable ya?
grep -l 'useRekaDialogFix' apps/web/src/
```

**Casos** (todos resueltos vía el composable):
- 2026-05-14 — `InventoryView.vue`: historial y delete congelaban UI.
- 2026-05-14 — `HouseBedMap.vue`: bulkDeleteBeds, bulkChangeType, startEditFloorLabel, openChangeSector.
- 2026-05-14 — `BedAssignmentsView.vue`: isAutoAssignDialogOpen, isClearAssignmentsDialogOpen.
- 2026-10-19 — `ParticipantList.vue` (7 ítems: bulk mensaje/edición/delete, columnas, importar, exportar, imprimir), `TablesView.vue` (5 ítems de impresión), `ResponsabilitiesView.vue` (imprimir e imprimir-doc), `ServiceTeamsView.vue` (imprimir).

**`window.print` desde el menú congela igual que un Dialog** — misma causa (el body lock de reka al cerrar el menú), mismo fix (`deferOpen`). La excepción son los handlers que arman su **propia ventana** (`window.open` + `win.print()`, patrón `usePrintableDocument`): el diálogo de impresión corre en la otra ventana y esta página no se ve afectada — `HouseBedMap.printMap` es el ejemplo.

**Guard anti-regresión**: `apps/web/src/test/dropdownMenuFreezeGuard.test.ts` escanea los `.vue` y falla si un `DropdownMenuItem @click` imprime o abre un overlay (`= true` / nombre con Dialog|Modal) sin `deferOpen`. Los modales `<Teleport>` custom y los prints en ventana nueva van en allowlists con motivo; el test también detecta entradas huérfanas (ítem migrado a `deferOpen` → borrar la entrada).

**Al auditar "papel sucio" al imprimir, el grep de `print:` no alcanza** (lección del falso positivo de `MedicinesReportView`, 2026-10-19: se declaró "cero reglas print" con un patrón incompleto). Las reglas de impresión del repo viven en tres sitios que un grep de utilidades Tailwind no ve:
- clases custom tipo `no-print` (sin dos puntos — `@media print { .no-print { display:none } }`),
- `<style>` **global** (no scoped) de componentes madre — `ParticipantList.vue` define el print de sus wrappers,
- el layout: `AppLayout.vue` oculta sidebar/botones/fixed al imprimir.

Antes de afirmar que una vista "no tiene estilos de impresión", buscar `no-print`, `@media print` y revisar el componente que la envuelve.

---

## 2. Safari iOS blank page

**Síntoma**: en iPhone/iPad la app abre con pantalla en blanco. Error en logs: `Maximum call stack size exceeded`. Funciona en Chrome desktop.

**Causa**: stack overflow al evaluar módulos importados estáticamente. Safari iOS tiene límite de stack ~2-3x más bajo que desktop.

**Reglas**:
- `apps/web/src/main.ts` MUST usar dynamic `await import()` — los static imports causan stack overflow.
- TODAS las rutas en `router.ts` MUST ser lazy: `() => import('@/views/Foo.vue')`.
- Traducciones (`*.json` de next-intl): escapar `@` como `{'@'}` (ej. `correo{'@'}ejemplo.com`) o vue-i18n compiler explota.
- `country-state-city` (paquete de 8MB) MUST usar `defineAsyncComponent` o el bundle explota.
- `App.vue` MUST tener UN SOLO root element — multi-root fragments rompen DOM en Safari.

**Deploy**:
- El deploy publica cada build en un release nuevo (`apps/web/releases/<id>`) y cambia el symlink `dist` de una vez, así que no se mezclan chunks viejos y nuevos. **No limpies ni copies nada dentro de `dist/` a mano**: es el release vivo. Rollback del web: README § Rollback.
- Usar `?v=` cache bust en el entry JS.
- SSH server: `ssh -i ~/.ssh/lightsail-emaus.pem ubuntu@18.116.102.104`, path `/var/www/emaus/apps/web/dist` (symlink al release vivo).

**Detalle**: skill `safari-ios-compatibility` (`.ruler/skills/safari-ios-compatibility/SKILL.md`).

---

## 3. Timezone CDMX salta un día

**Síntoma**: el default de un picker arranca el día antes del esperado (ej. 04 jun cuando el retiro empieza el 05). Filtros por rango horario descartan registros válidos. `min`/`max` de un input bloquea el último día.

**Causa**: el backend devuelve fechas en ISO UTC (`"2026-06-05T00:00:00.000Z"`). En CDMX (UTC-6) eso es **04 jun 18:00 hora local**. `.getDate()`, `.setHours()` operan sobre la hora local desplazada → el calendario "salta" un día.

**Patrón seguro** — extraer `YYYY-MM-DD` del string ANTES de construir el `Date`:

```ts
function calendarDateOnly(value: string | Date | null | undefined) {
  if (!value) return null;
  const raw = value instanceof Date ? value.toISOString() : String(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.slice(0, 10));
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}
const c = calendarDateOnly(retreat.startDate);
const localDefault = new Date(c.y, c.m - 1, c.d, 8, 0, 0, 0); // 08:00 LOCAL
const minLocal = `${c.y}-${pad(c.m)}-${pad(c.d)}T00:00`; // input datetime-local
```

**Reglas**:
- **Nunca** `new Date(isoUtc).setHours(...)` para construir un default de UI sin normalizar primero.
- En tests, fijá el TZ: `process.env.TZ = 'America/Mexico_City'`.
- Helpers existentes: `atLocalHour()`/`toLocalInput()` en `SantisimoAdminView.vue`, `calendarDateOnly()` en `AngelitoAvailabilityEditor.vue`.

**Casos**: 2026-05-08 — editor de disponibilidad de angelitos: default arrancaba el día anterior.
**Detalle**: skill `timezone-handling` + `CLAUDE.md` sección "Manejo de fechas y zonas horarias".

---

## 4. Checkbox y Switch de reka-ui ignoran `:checked`

**Síntoma**: el usuario marca una casilla o mueve un switch y **no pasa nada visible**. A veces
la acción sí ocurre por detrás (el contador sube, el filtro se aplica) pero el control se ve
apagado; a veces no ocurre nada en absoluto. El usuario lo reporta como *"seleccioné y me dice
que no seleccioné ninguna"*.

**Causa**: reka-ui 2.x sólo entiende **`modelValue` / `update:modelValue`**. El par
`checked` / `update:checked` de radix-vue se descarta en silencio: la prop cae como atributo HTML
en el `<button>` interno y el emit nunca se dispara.

| Lo que escribís | `data-state` | Evento al hacer clic |
| --- | --- | --- |
| `:model-value="true"` | `checked` ✅ | `update:modelValue` ✅ |
| `:checked="true"` | `unchecked` ❌ | `update:modelValue` (el handler de `@update:checked` nunca corre) ❌ |

```vue
<!-- ❌ MAL -->
<Checkbox :checked="row.selected" @update:checked="toggle(row.id)" />
<Switch v-model:checked="override.granted" />

<!-- ✅ BIEN -->
<Checkbox :model-value="row.selected" @update:model-value="toggle(row.id)" />
<Switch v-model="override.granted" />

<!-- Tercer estado del checkbox: NO existe la prop `indeterminate` -->
<Checkbox :model-value="allSelected ? true : (someSelected ? 'indeterminate' : false)" />
```

**Combinación que engaña**: `:checked` + `@click="toggle(...)"`. El clic funciona (es un evento
DOM), así que la selección avanza, pero la casilla nunca se pinta. Es el caso más difícil de ver
en una demo rápida y el que más confunde al usuario.

**Por qué la suite no lo atrapa**: `apps/web/src/test/setup.ts` mockea `@repo/ui` entero con
componentes que aceptan cualquier prop. Ningún test montado con el mock global puede ver esto.
El guard vive en `apps/web/src/test/repoUiToggleApi.test.ts`, que importa los componentes
**reales** por ruta relativa (`../../../../packages/ui/src/...`, saltándose el mock) y además
grepea `apps/web` para que no reaparezca la forma vieja. Si un test de una vista necesita
comprobar selección, su `vi.mock('@repo/ui')` local debe replicar el contrato real
(ver `src/components/community/__tests__/ImportMembersModal.test.ts`).

**Ojo al arreglar el wrapper de `@repo/ui`** (`packages/ui/src/components/ui/switch/Switch.vue`),
dos trampas que costaron un rato:

- `useForwardPropsEmits` re-emite `update:modelValue` **además** del que emite el wrapper: cada
  handler del consumidor se ejecutaría dos veces y un toggle volvería a su estado inicial. Hay que
  escribir el forward a mano.
- Vue castea a `false` una prop booleana ausente, así que `props.modelValue ?? props.checked`
  **nunca** llega a `checked`. Las props de valor tienen que declararse con
  `withDefaults(..., { checked: undefined, modelValue: undefined })`.

**Auditar el repo**:
```bash
grep -rn 'Checkbox.*:checked\|Checkbox.*@update:checked' apps/web/src/
grep -rn 'v-model:checked' apps/web/src/          # afecta a Switch
# `<input type="checkbox" :checked>` nativo NO es bug: filtrá por el componente.
```

**Casos**:
- 2026-08-20 `ImportMembersModal.vue` — "seleccionar todos" no hacía nada y los checks de fila
  nunca se pintaban; `RetreatRoleManagementView.vue` — el switch Permitir/Denegar estaba muerto,
  imposible crear un override de denegación; `FilterDialog.vue` — el switch de etiquetas se veía
  apagado con el filtro aplicado.

---


### El mismo defecto en `Progress`: `:value` deja la barra en cero (2026-09-07)

No es exclusivo de los controles de formulario: **cualquier** envoltorio de `@repo/ui` sobre
reka-ui hereda `…RootProps`, y ahí la prop es `modelValue`. `Progress.vue` la declara con
`withDefaults(..., { modelValue: 0 })`, así que `:value="80"` cae como atributo y la barra se
pinta **al 0 %** — sin error, sin warning, sin test rojo.

```vue
<Progress :value="rate" />        <!-- ❌ barra vacía siempre -->
<Progress :model-value="rate" />  <!-- ✅ -->
```

**Cómo se detecta**: mirando la pantalla. El mock global de `@repo/ui` acepta cualquier prop, así
que la suite pasa igual (misma causa que arriba). El guard es
`apps/web/src/test/repoUiProgressApi.test.ts`, que importa el `Progress` real y además lleva una
**allowlist de la deuda conocida**: 14 ocurrencias con `:value` (7 en `RetreatDashboardView.vue`,
7 en `TelemetryDashboardView.vue`) que ya estaban y siguen pintando barras vacías. Si vas a tocar
esas vistas, arreglalas y bajá el número de la allowlist; un archivo nuevo con `:value` rompe el
test a propósito.

Regla general que sale de las dos: **antes de pasarle una prop a un componente de `@repo/ui`,
comprobá su nombre en `packages/ui/src/components/ui/<nombre>/`.** La intuición de Vue/HTML
(`checked`, `value`, `indeterminate`) es justo la que falla, y falla en silencio.

## 5. Set/Map en `ref` no son reactivos

**Síntoma**: agregás/quitás elementos a un `Set` o `Map` envuelto en `ref()`, pero los `computed` o templates que dependen de `.has()` / `.get()` no se actualizan.

**Causa**: Vue 3 tracking funciona sobre objetos y arrays. `Set.has()` y `Map.get()` no son interceptados por el sistema de reactividad de Vue cuando viven dentro de un `ref`.

```ts
// ❌ MAL: el template no reacciona a .add()/.delete()
const selectedIds = ref<Set<number>>(new Set());
const isSelected = computed(() => selectedIds.value.has(currentId));

// ✅ BIEN: usar arrays o Record
const selectedIds = ref<number[]>([]);
const isSelected = computed(() => selectedIds.value.includes(currentId));

// O Record si necesitás lookup por clave
const colorById = ref<Record<number, string>>({});
```

> Workaround si necesitás Set/Map: reasignar el contenedor entero al mutarlo (`selectedIds.value = new Set([...selectedIds.value, newId])`), pero es feo. Mejor usar arrays.

---

## 6. SQLite recreate-table borra data en tablas hijas

**Síntoma**: después de correr `pnpm --filter api migration:run`, tablas hijas (`community_member`, `community_meeting`, etc.) están vacías sin error visible. El backup pre-migration tiene la data intacta.

**Causa**: cuando una migration recrea una tabla padre con `CREATE/COPY/DROP/RENAME`, TypeORM envuelve `up()` en una transacción. SQLite documenta que `PRAGMA foreign_keys = OFF` **se ignora** dentro de una transacción ya iniciada. El `DROP TABLE` cascadea por las FK `ON DELETE CASCADE` de las tablas hijas y borra todo.

**Fix obligatorio** — toda migration con `DROP TABLE` sobre tabla con FKs entrantes DEBE declarar:

```ts
export class FooBar20260507120000 implements MigrationInterface {
  transaction = false;   // ← TypeORM no envuelve up()/down() en transacción
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`PRAGMA foreign_keys = OFF`);
    // CREATE new → COPY → DROP old → RENAME
    await queryRunner.query(`PRAGMA foreign_keys = ON`);
  }
}
```

**Antes de aprobar/correr la migration**:
1. ¿`transaction = false` está declarado? Si no, exigirlo.
2. ¿Hay test seed-and-verify? Insertar rows en cada hija, correr `up()`, validar `COUNT(*)` ≠ 0.
3. ¿Backup manual hecho? `cp apps/api/database.sqlite apps/api/database.sqlite.backup-<desc>`.

**Recuperación** si ya pasó y hay backup:
```sql
ATTACH DATABASE 'database.sqlite.backup-X' AS bak;
INSERT INTO main.community_member SELECT * FROM bak.community_member
  WHERE id NOT IN (SELECT id FROM main.community_member);
DETACH DATABASE bak;
```

**Casos**: 2026-05-07 — `AddPublicRegistrationToCommunity` perdió 66 `community_member` + 8 `community_meeting`.
**Detalle**: skill `sqlite-migrations` (`.ruler/skills/sqlite-migrations/SKILL.md`).

---

## 7. Tap-to-assign no funciona en móvil/DevTools

**Síntoma**: en móvil (o en Chrome DevTools touch emulation) el usuario tapea un participante y luego una zona, pero la asignación no se dispara. El drag-and-drop sí funciona.

**Causa**: Chrome DevTools dispara `touchmove` aunque el usuario no mueva (drift del mouse en hold ~1280ms). Cualquier detector de scroll basado en `touchmove` o delta de posición da falsos positivos.

**Fix**: los elementos zona necesitan AMBOS handlers — `@touchend` Y `@click`:

```vue
<div
  @touchend="tapZone(zoneId)"
  @click="tapZoneClick(zoneId)"
>…</div>

<!-- Pills asignados adentro de la zona necesitan @click.stop -->
<span class="pill" @click.stop>…</span>
```

- `useTapAssign.ts` expone `onZoneClick` que chequea `tappedParticipant` y llama al callback.
- `touchend` se dispara primero y limpia `tappedParticipant` → el `click` queda como no-op automático.
- Usar `lastHandledByTouch` timestamp guard de 500ms para evitar double-fire.

---

## 8. Jest mock factory con ESM experimental

**Síntoma**: `ReferenceError: Cannot access 'mockX' before initialization` en tests del backend (`apps/api`) cuando se corre con `NODE_OPTIONS=--experimental-vm-modules`.

**Causa**: con ESM experimental, los factories de `jest.mock()` se hoizan antes de cualquier declaración del módulo. Las `const`/`let` del scope del módulo no están inicializadas cuando el factory ejecuta.

```ts
// ❌ MAL: mockSendEmail no existe aún cuando factory corre
const mockSendEmail = jest.fn();
jest.mock('@/services/emailService', () => ({
  EmailService: jest.fn(() => ({ sendEmail: mockSendEmail })),
}));

// ✅ BIEN: factory sin referencias externas
jest.mock('@/services/emailService', () => ({
  EmailService: jest.fn(() => ({
    sendEmail: jest.fn().mockResolvedValue(true),
  })),
}));
```

**Para verificar llamadas**: usar `result.sent`, `signupId` en un `Map`, o estado observable — no accedas al mock internamente. `jest.requireMock` puede dar contextos distintos con ESM.

**`await import()` DENTRO del test resuelve otra instancia del módulo.** Un
`const { fn } = await import('@/services/xService')` escrito dentro del `it()` devuelve un módulo
distinto del que cargó el `test-setup`, con un `AppDataSource` **sin** el swap a la base de test.
Salta como `ConnectionIsNotSetError: Connection with sqlite database is not established` en la
primera transacción — idéntico a un bug de producción. El import va **estático, arriba del
archivo**. (2026-08-31, al testear `anonymizeParticipantByToken`.)

**Singletons**: instanciar el servicio directo en cada test para estado limpio:
```ts
const svc = new (MyService as any)();
```

**Detalle**: `CLAUDE.md` sección "Tests de servicios con singleton".

---

## 9. Tests de autorización 403 con ESM + path aliases

**Síntoma**: querés testear que un endpoint devuelve 403, hacés `jest.mock('@/middleware/authorization')` con `jest.requireMock(...)`, pero el mock no se aplica y la request pasa.

**Causa**: con ESM + path aliases (`@/`), `jest.requireMock('@/middleware/authorization')` puede no retornar el mismo objeto que el `import` del módulo testado. Hay dos contextos distintos del módulo y el mock vive en uno solo.

**Workaround actual**: los tests de integration **no testean el 403**. Solo testean el happy-path de la lógica de negocio. La autorización se cubre en tests de middleware independientes (sin path aliases).

**Detalle**: `CLAUDE.md` sección "Tests de autorización 403".

---

## 10. Tests Vue con componentes `defineModel`

**Síntoma**: un test de un componente que usa `<Input type="number" :min="0" :max="100" />` falla porque el mock global de `Input` en `apps/web/src/test/setup.ts` no incluye `min`/`max`.

**Causa**: los mocks globales de `@repo/ui` en `setup.ts` solo exponen las props básicas (Input/Button/Tooltip). Si tu componente usa más atributos HTML, hay que sobrescribir el mock localmente.

```ts
// En el .test.ts del componente:
vi.mock('@repo/ui', () => ({
  Input: {
    name: 'Input',
    props: ['modelValue', 'type', 'min', 'max'],
    emits: ['update:modelValue'],
    template:
      '<input :type="type" :value="modelValue" :min="min" :max="max" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  // ... resto de componentes que necesitas
}));
```

**No uses cast TS dentro de templates** — Vue compila el template y rechaza `as HTMLInputElement` en strings. Pasá el valor crudo del evento.

**Detalle**: `CLAUDE.md` sección "Tests para componentes con `defineModel`".

---

## 11. Button con `as` string ignora componentes Vue (router-link)

**Síntoma**: un `<Button as="router-link" to="/x">` renderiza visualmente correcto pero el click no navega a ninguna parte. Tampoco hay error en consola.

**Causa**: `@repo/ui/Button` envuelve a `Primitive` de `radix-vue`. El prop `as` espera un **nombre de tag HTML** (`button`, `a`, `div`) o un **componente importado**. Cuando recibe un string como `"router-link"` o `"RouterLink"`, lo trata como custom element HTML, no como componente Vue → el browser renderiza un `<router-link>` literal y no hace nada al click.

**Fix** — usar el patrón `as-child` de Radix (el `Button` aplica sus clases al child y delega comportamiento):

```vue
<!-- ❌ MAL — no navega -->
<Button as="router-link" to="/login">
  Ir al login
</Button>

<!-- ✅ BIEN — patrón as-child -->
<Button as-child>
  <router-link to="/login">Ir al login</router-link>
</Button>
```

**Alternativa equivalente** — pasar el componente importado a `:as` (no string):

```vue
<script setup>
import { RouterLink } from 'vue-router';
</script>
<Button :as="RouterLink" to="/login">Ir al login</Button>
```

**Auditar el repo**:
```bash
# Cualquier as= con string que NO sea HTML tag estándar
grep -rEn 'as="[a-z-]+"' apps/web/src/ | grep -v 'as="\(button\|a\|div\|span\|form\|label\|input\|select\|ul\|li\|nav\|section\|article\|h[1-6]\|p\|img\|table\)"'

# Específicamente router-link / RouterLink
grep -rEn 'as="(router-link|RouterLink|Router-Link)"' apps/web/src/

# as= con PascalCase (suele ser un componente Vue, no un HTML tag)
grep -rEn 'as="[A-Z][a-zA-Z]+"' apps/web/src/
```

**Aplica al mismo patrón en**: cualquier componente de `@repo/ui` basado en `Primitive` de radix-vue/reka-ui (Button, Badge, Card, etc.). El mismo bug ocurriría con `<Badge as="router-link">`.

**Casos**:
- 2026-05-17 `apps/web/src/views/VerifyEmailView.vue:19` — el botón "Ir al login" tras verificar email no navegaba. Fix con `as-child` + computed `continueTarget`/`continueLabel` para enviar al user autenticado a `/app` en lugar de `/login`.

**Detalle**: docs de radix-vue sobre [`Primitive` y `as-child`](https://www.radix-vue.com/utilities/primitive).

---

## 12. Ícono/componente usado sin importar en `<script setup>`

**Síntoma**: un botón (u otro elemento) aparece **sin su ícono** — el hueco está pero el SVG no. No hay error en consola y **`pnpm build` (vue-tsc) pasa sin quejarse**.

**Causa**: en `<script setup>`, un componente usado en el template (p. ej. `<Trash2 />`) debe estar **importado**. Si falta el import, Vue no lo resuelve y **renderiza nada** en silencio. `vue-tsc` no lo detecta como error de tipos, así que el build queda verde. Los tests con mock global de lucide tampoco fallan (el mock resuelve el ícono aunque el componente real no lo importe).

**Fix** — importar el ícono en el bloque de imports de lucide:

```ts
import { Plus, Edit as EditIcon, Trash2 } from 'lucide-vue-next'; // ← faltaba Trash2
```

**Auditar el repo** — íconos usados en template pero ausentes del import (heurística):
```bash
# Lista íconos PascalCase usados en <template> y compáralos con el import de lucide del archivo
grep -oE '<[A-Z][A-Za-z0-9]+' apps/web/src/components/layout/Sidebar.vue | sort -u
```

**Casos**:
- 2026-07-21 `Sidebar.vue` — el botón "Eliminar retiro" salía sin ícono porque `Trash2` se usaba en el template pero no estaba en el import de `lucide-vue-next`. El build pasó igual.

**Relacionado**: distinto del bug del **mock** de lucide en tests (agregar el ícono al allowlist de `src/test/setup.ts`) — aquí el problema es el import en el **componente real**.

---

## 13. Tooltip lento: `title` nativo vs reka-ui

**Síntoma**: el usuario pasa el mouse sobre un elemento y el texto de ayuda **tarda ~1s en aparecer** (o se siente lento).

**Causa**: se usó el atributo **`title` nativo** del HTML. El navegador tiene un delay fijo (~700ms+) no configurable para mostrar el tooltip nativo.

**Fix** — usar el componente **`Tooltip` de `@repo/ui`** (reka-ui) con `delay-duration` corto:

```vue
<script setup>
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@repo/ui';
</script>

<TooltipProvider :delay-duration="150">
  <Tooltip>
    <TooltipTrigger as-child>
      <Button variant="outline" size="icon"><Trash2 class="w-4 h-4" /></Button>
    </TooltipTrigger>
    <TooltipContent>Eliminar retiro</TooltipContent>
  </Tooltip>
</TooltipProvider>
```

Notas:
- `TooltipTrigger as-child` envuelve el elemento real (Button, incluso un `SelectTrigger`) — el contexto de reka-ui va por provide/inject, así que anidar dentro de un `Select` funciona.
- Un `TooltipProvider` puede envolver varios `Tooltip` (fija el delay para todos).

**Auditar el repo**:
```bash
grep -rnE ':?title=' apps/web/src/ | grep -v 'EmptyState\|<title>'   # candidatos a migrar a Tooltip
```

**Casos**:
- 2026-07-21 `Sidebar.vue` / `MyRetreatsView.vue` — el nombre del retiro y los botones +/✏️/🗑️ usaban `title` nativo (lento); migrados a `Tooltip` de reka-ui.

---

## 14. Confirmación por nombre nunca se habilita (whitespace)

**Síntoma**: un diálogo de borrado tipo "escribe el nombre para confirmar" deja el botón **deshabilitado aunque el usuario escribió el nombre exacto** que se muestra en pantalla.

**Causa**: la comparación trimea **solo un lado**: `input.trim() === entidad.nombre`. Si el nombre guardado en la BD trae **espacios al borde** (frecuente en datos reales, p. ej. `"… | Mexico City "`), nunca coincide.

**Fix** — trimear **ambos lados**:

```ts
const canConfirm = computed(
  () => !!retreat.value && input.value.trim() === (retreat.value.parish ?? '').trim(),
);
```

**Casos**:
- 2026-07-21 `DeleteRetreatDialog.vue` — el `parish` del retiro tenía un espacio final; la confirmación por nombre era imposible hasta trimear ambos lados. Descubierto en el e2e por la UI real (no lo veían los tests con nombres limpios).

**Detalle**: feature completa en `docs/features/retreat-deletion.md`.

---

## 15. Caracteres invisibles del autofill móvil bloquean la validación

**Síntoma**: el usuario llena un formulario desde el celular y **no puede avanzar de paso**. Manda capturas donde todos los campos se ven llenos y correctos. Si acaso llega a ver el error, es absurdo: "el teléfono solo puede contener números" sobre un número que en pantalla es 100% numérico.

**Causa**: al autocompletar desde **Contactos** (o al pegar), iOS envuelve el valor en **caracteres de formato Unicode invisibles** — marcas bidi `U+202D`/`U+202C`, espacios de ancho cero `U+200B`, BOM `U+FEFF` — y deja espacios al borde. No se ven, pero cuentan como contenido: `DIGITS_ONLY_REGEX` falla (`not_digits`) y `z.string().email()` rechaza el correo.

Por qué el usuario no puede diagnosticarlo solo:
- El único aviso es un toast que se desvanece, fácil de perder en móvil.
- El borde rojo **desaparece al tocar el campo** (el `watch` sobre `formData` limpia el error al editar) → para cuando mira, no hay rastro.
- Lo percibe como "el botón Siguiente no hace nada".

**Fix** — ya aplicado para teléfonos y correos del registro (2026-08-14). El saneo vive en `packages/types/src/text.ts` y se aplica en el schema, no en el componente, para que el valor limpio sea el que se persiste:

```ts
// Campo nuevo de correo: usar los helpers, NO el viejo preprocess de ''→undefined
emergencyContact1Email: optionalEmailField(z.string().email().optional()),

// normalizePhone ya limpia los invisibles antes de quitar separadores
normalizePhone('\u202D5530978314\u202C'); // → '5530978314'
```

**Diagnosticar un campo sospechoso** (consola del navegador):
```js
[...document.querySelector('#cellPhone').value].map((c) => c.codePointAt(0).toString(16));
// 202d / 202c / 200b / feff en la lista = es esto.
```

**Desbloqueo inmediato del usuario, sin deploy**: borrar el campo completo y teclear el valor a mano, sin pegar ni aceptar la sugerencia de autocompletar.

**Al escribir tests de esto**: nunca dejes el carácter invisible **literal** en el archivo — va como escape (`'\u202D'`) o constante con nombre. Literal es ilegible en el diff y un formatter puede comérselo sin dejar rastro, y entonces el test pasa por la razón equivocada.

**Auditar el repo** — validaciones estrictas sobre texto de formulario que aún no sanean:
```bash
# Campos de correo con el preprocess viejo (solo ''→undefined)
grep -rn "val === '' ? undefined" apps/web/src/ packages/types/src/

# Validaciones de solo-dígitos que no pasen por normalizePhone
grep -rn "\^\[0-9\]" packages/types/src/ apps/api/src/
```

**Casos**:
- 2026-08-14 registro de servidor de Celaya (`/celayav/server`) — un servidor no pasaba del paso 1; reproducido en producción con WebKit emulando iPhone. Mismo síntoma que el bug de la lada (`+52`/`044`) de junio, causa distinta.

**Detalle**: `docs/features/mobile-autofill-input-sanitization.md` (y `docs/features/phone-validation-by-country.md` para la regla por país).

---

## 16. Fallos fantasma al correr dos jest a la vez (api)

**Síntoma**: `pnpm --filter api test` reporta un puñado de tests fallidos en suites que no tocaste, con errores de base de datos (`SQLITE_MISUSE: Database handle is closed`, `QueryFailedError`). Corriendo esas mismas suites solas, todas pasan.

**Causa**: dos procesos de jest compartiendo la base SQLite de test. Ocurre fácil sin darse cuenta: lanzás la suite completa en background y mientras tanto corrés un subconjunto para ir mirando, o quedó viva una corrida anterior. El segundo proceso cierra el handle que el primero está usando.

**Antes de investigar un fallo de la suite, verificá que solo haya una corrida**:
```bash
ps aux | grep "[j]est" | wc -l    # más de un jest node = los fallos pueden ser fantasma
pkill -f jest                     # dejá una sola corrida y repetí
```

**Otras dos cosas que muerden en la misma tarea**:
- La suite completa puede morir con **SIGABRT (exit 134)** por memoria antes de imprimir el resumen. Correrla con más heap y pedir el resultado estructurado evita quedarse sin dato: `NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=8192" npx jest --forceExit --silent --json --outputFile=/tmp/api-result.json`.
- Si redirigís con `| tail -N`, el archivo de salida se queda solo con esas N líneas **y el exit code es el de `tail`** (0 aunque jest falle). Para diagnosticar, redirigí el log completo.

**Para comprobar que un fix es el que hace pasar un test** (que el test falla sin él), **no uses `git stash`**: el stash abarca el árbol completo, y al hacer `pop` puede chocar con artefactos generados (p. ej. `apps/web/playwright-report/index.html`) y dejar marcadores de conflicto en archivos que no tienen nada que ver. Copiá el archivo, revertí la línea, corré, restaurá:
```bash
cp packages/types/src/phone.ts /tmp/phone.ts.bak
# … revertir el cambio y correr el test (debe fallar) …
cp /tmp/phone.ts.bak packages/types/src/phone.ts
```

**Casos**:
- 2026-08-14 — al validar el fix del autofill (#15), una corrida completa reportó 18 tests fallidos en 6 suites; con un solo jest corriendo, la suite dio 191 suites / 3039 tests en verde.

---

## 17. happy-dom: `body.style` se queda pegado tras resetearlo

**Síntoma** (solo en tests del web, `environment: 'happy-dom'`): un test que verifica el bloqueo de scroll de un modal falla con `expected '' to be 'hidden'`. Corrido aislado (`-t "..."`) pasa; en el archivo completo falla. El componente sí funciona en el navegador.

**Causa**: una vez que **algún** test del archivo ejecuta `document.body.style.overflow = ''` (por ejemplo el `onBeforeUnmount` del componente al desmontarlo con el modal abierto), el *getter* `document.body.style.overflow` devuelve `''` para siempre en ese archivo. Las escrituras posteriores sí llegan al **atributo** `style` — solo el getter miente. No es un bug de Vue ni del componente; se reproduce sin Vue:

```ts
it('a', () => { document.body.style.overflow = 'hidden'; document.body.style.overflow = ''; });
it('b', () => { document.body.style.overflow = 'hidden';
  expect(document.body.style.overflow).toBe('hidden');   // ❌ recibe ''
  expect(document.body.getAttribute('style')).toContain('overflow: hidden'); // ✅
});
```

**Fix en el test** — leer el atributo, no la propiedad:
```ts
const bodyStyle = () => document.body.getAttribute('style') ?? '';
expect(bodyStyle()).toContain('overflow: hidden');
expect(bodyStyle()).not.toContain('overflow: hidden');   // tras cerrar
```
`style.setProperty('overflow', 'hidden')` también sortea el getter, pero no cambies el componente por una limitación del entorno de test.

**Casos**:
- 2026-08-17 — `LandingVideos.test.ts` (modal del showcase de videos del landing): el test de Escape + scroll lock fallaba solo al correr después del test que deja el player abierto.

---

## 18. El preview del enlace no muestra el retiro

**Síntoma**: se comparte `https://emaus.cc/<slug>` por WhatsApp y la tarjeta sale genérica (o sin
título ni imagen), en vez de «Retiro Emaús Celaya · 28 al 30 de agosto de 2026».

**Causa raíz permanente**: los rastreadores **no ejecutan JavaScript**. Del SPA solo leen las metas
de `index.html`. El preview por retiro lo resuelve nginx desviando esos user agents a
`/api/og/<slug>` (ver `docs/features/link-previews-og.md`).

**Diagnóstico, en este orden** — cada paso descarta una causa distinta:

```bash
# 1. ¿El endpoint responde con las metas del retiro? (si falla: API viejo o sin desplegar)
curl -s -A "WhatsApp/2.23" https://emaus.cc/api/og/<slug> | grep "og:title"

# 2. ¿nginx desvía al rastreador? (si devuelve el HTML del SPA: falta copiar el conf o recargarlo)
curl -s -A "facebookexternalhit/1.1" https://emaus.cc/<slug> | grep "og:title"

# 3. ¿Las URLs salen absolutas y del dominio real? (si dicen localhost:5173: falta FRONTEND_URL)
curl -s -A "WhatsApp/2.23" https://emaus.cc/api/og/<slug> | grep -E "og:url|og:image"

# 4. ¿Una persona sigue recibiendo el SPA? (debe traer el div de la app)
curl -s https://emaus.cc/<slug> | grep 'id="app"'
```

**Causas por frecuencia**:

1. **nginx no recargado** tras copiar `nginx.conf`: `sudo nginx -t && sudo systemctl reload nginx`.
2. **`FRONTEND_URL` mal en `.env.production`**: de ahí salen `og:url` y `og:image`; si apunta a
   localhost, la tarjeta sale con URLs inservibles. Es la misma variable del CORS.
3. **Caché del rastreador**: WhatsApp y Facebook guardan el preview con fuerza. Forzar en
   `https://developers.facebook.com/tools/debug/` con «Scrape Again»; WhatsApp reutiliza ese caché.
   Sin este paso, un fix correcto parece no haber funcionado.
4. **El bloque de nginx se perdió** en una edición del conf. Lo cubre
   `apps/api/src/tests/infrastructure/nginxOgPreview.simple.test.ts`.

**Ojo**: un slug inexistente o un retiro con `isPublic = false` devuelven la tarjeta genérica **a
propósito**, para no confirmar si existe un retiro privado detrás de esa URL. No es un bug.

---

## 19. El encabezado repetido con `position: fixed` se pinta al pie y tapa el texto

**Síntoma**: en el PDF impreso desde el navegador, la franja del encabezado (retiro / fecha)
aparece **abajo de la página, encima del último párrafo**, en vez de arriba y en cada hoja.

**Causa**: `position: fixed` **no** es la forma de repetir un encabezado por página en Chrome. Con
un `top` negativo (para meterlo en el margen de `@page`) el motor lo coloca al final del flujo y lo
superpone al contenido. CSS Paged Media sí define `@top-left`/`@top-right`, pero **Chrome no los
soporta** — son de motores como Prince o WeasyPrint.

**Fix**: hay dos caminos y ninguno es CSS puro:

- **Diálogo del navegador** (`window.print()`): no se puede. El encabezado va solo en la primera
  hoja, como parte del flujo normal.
- **PDF generado**: el generador pinta el encabezado y el pie por página. Con jsPDF, en una pasada
  final (`paintChrome`) cuando ya se sabe el total de páginas.

**Auditar**: `grep -rn "position: fixed" apps/web/src --include=*.ts --include=*.vue` dentro de
hojas de impresión.

**Caso**: 2026-08-17, hoja A4 de las preparaciones. Detalle: `printable-documents`.

---

## 20. Texto con negritas: se pierden o se inventan espacios

**Síntoma**: en un PDF generado por código, `**SERVIR**?` sale impreso como `SERVIR ?`, o dos
palabras aparecen pegadas.

**Causa**: al componer texto con estilos mezclados hay que partirlo en palabras para calcular el
ajuste de línea, y al hacerlo **se pierde la información de si había un espacio** entre dos trozos
de distinto estilo. Poner un espacio entre todos, o entre ninguno, falla en la mitad de los casos.

**Fix**: cada unidad de composición guarda un `spaceBefore` con lo que había en el original:

```ts
// apps/web/src/utils/markdownToPdf.ts
export interface TextUnit extends Piece { spaceBefore: boolean; newline?: boolean }
export function toUnits(pieces: Piece[], forceItalic?: boolean): TextUnit[]
```

Y al empezar línea nueva, el `spaceBefore` de la primera unidad se descarta.

**Ojo con el falso positivo**: al revisar el PDF renderizado a baja resolución (`pdftoppm -r 80`)
las palabras **parecen** pegadas aunque el archivo esté bien. Comprobar siempre con
`pdftotext archivo.pdf -`, que es lo que de verdad hay.

**Guard**: `apps/web/src/utils/__tests__/markdownToPdf.test.ts` (bloque `toUnits`).

**Caso**: 2026-08-17, PDF de las preparaciones. Detalle: `printable-documents`.

---

## 21. La suite de jest falla en suites distintas cada vez (sin tocar ese código)

**Síntoma**: `pnpm --filter api test` completo falla con 20+ tests en `houseService`; se repite y
ahora fallan `retreatService` y `responsabilityAttachment`, y `houseService` pasa. Aisladas, todas
pasan.

**Causa**: **presión de memoria en la máquina**, no el código. Los síntomas típicos son
`RangeError: Maximum call stack size exceeded` en un regex sobre un string grande, y
`Exceeded timeout of 10000 ms` en tests que normalmente tardan milisegundos.

**Diagnóstico**:

```bash
top -l 1 -n 0 | grep -E "^(Load Avg|PhysMem)"   # >20G en compressor y <6G unused = esto es
npx jest --runInBand <las suites que fallaron>   # si pasan aisladas, es ruido
```

**Fix**: liberar memoria (skill `mac-performance`) y repetir. Si hace falta correr la suite
igualmente, `--runInBand` reduce el pico frente a los 5 workers por defecto.

**No confundir con el #16** (dos jest a la vez pisándose la SQLite de test), que da `SQLITE_MISUSE`
y es determinista mientras haya dos procesos.

**Caso**: 2026-08-17, Mac con 57G usados y 23G comprimidos.

---

## 22. La pantalla lee un campo legacy que el formulario ya no llena

**Síntoma**: el usuario captura algo y la app le muestra que no hay nada. No es un error ni un
formulario que no guarda: **el dato está bien guardado**, pero la pantalla que lo muestra lee otro
lugar. El usuario lo cuenta como *"lo seleccioné y me dice que no seleccioné ninguna"*.

**Causa**: una feature migró de columnas fijas en `participant` a una tabla por retiro
(el caso típico: `needsWhiteShirt` / `needsBlueShirt` / `needsJacket` → `participant_shirt_size`
con los tipos de `retreat_shirt_type`). El formulario se migró; **una vista se quedó leyendo las
columnas viejas**, que hoy son siempre `null`. No hay error, no hay test rojo: la vista muestra el
valor por defecto ("No necesita", 0, vacío) con total naturalidad.

**Cómo confirmarlo rápido** — comparar dónde escribe el formulario contra dónde lee la vista:

```bash
# ¿Quién lee todavía las columnas viejas?
grep -rn 'needsWhiteShirt\|needsBlueShirt\|needsJacket' apps/web/src apps/api/src --include=*.ts --include=*.vue

# ¿Qué escribe de verdad el formulario? (mirá el payload real, no el código)
#   DevTools → Network → el POST, o un e2e con page.waitForRequest
```

**Chequeo mecánico útil** en formularios grandes: sacar las claves que el formulario escribe y
compararlas con las del schema de envío. Lo que no está en el schema, Zod lo strippea sin avisar.

```bash
python3 - <<'EOF'
import re
schema = open('packages/types/src/index.ts').read()
blk = schema[schema.index('export const participantSchema'):]
blk = blk[:blk.index('\n});')]
keys = set(re.findall(r'^\t(\w+):', blk, re.M))
view = open('apps/web/src/views/ParticipantRegistrationView.vue').read()
written = set(re.findall(r'formData\.value\.(\w+)\s*=', view)) | set(re.findall(r'v-model="formData\.(\w+)"', view))
print('se pierden al enviar:', sorted(written - keys))
EOF
```

**Dónde suele esconderse el mismo patrón**: pantallas de resumen/confirmación, reportes, cálculos
de inventario, exportaciones a Excel y plantillas de mensaje — todo lo que no se toca al migrar la
captura.

**Casos**:
- 2026-08-20 `ParticipantRegistrationView.vue` — el resumen del paso 6 del registro de servidor
  mostraba "No necesita" en las tres filas legacy mientras el paso 5 guardaba las tallas por tipo
  de playera. El servidor creía que su selección se había perdido; el payload la llevaba correcta.
- Mismo día, `inventoryService.ts` (`calculateTshirtQuantity` y hermanas) contaba servidores por
  esas mismas columnas: quedó inerte tras la migración `InventoryEnhancementsBundle` (los ítems
  están `isActive = 0` y las consultas filtran por activos), pero reactivar uno haría que el
  inventario pidiera cero playeras.

**El espejo: la vista lee la tabla nueva y el dato vive en la columna legacy.** La talla del
**caminante** tiene dos lugares: el registro web escribe `participant_shirt_size` (y también
`participants.tshirtSize`), pero el **import de Excel solo llena `participants.tshirtSize`**. Un
conteo de camisetas de caminantes que lea solo la tabla nueva sale en **cero** para los
importados, sin error. Leer una talla por caminante: su fila de `participant_shirt_size` de un
tipo del retiro y, si no tiene, `tshirtSize` (el Reporte de Bolsas lee solo la legacy).

```bash
# Por el dato, en una copia read-only de la DB (nunca la viva): caminantes con talla legacy
# vs con fila en la tabla nueva, para un retiro.
sqlite3 -readonly /ruta/copia.sqlite "SELECT COUNT(*) FROM retreat_participants rp
  JOIN participants p ON p.id = rp.participantId
  WHERE rp.retreatId = '<id>' AND rp.type = 'walker' AND p.tshirtSize IS NOT NULL"
sqlite3 -readonly /ruta/copia.sqlite "SELECT COUNT(*) FROM participant_shirt_size pss
  JOIN retreat_participants rp ON rp.participantId = pss.participantId
  WHERE rp.retreatId = '<id>' AND rp.type = 'walker'"
```

- 2026-10-02 `shirtReportService.ts` — el resumen de pedido del Reporte de Camisetas mostraba
  "11 inscritos, 0 piezas" en Buen Despacho (caminantes importados: 11 con `tshirtSize`, 0 filas
  en la tabla). Fix: `COALESCE(fila de la tabla, tshirtSize)`.
- Mismo hueco, **sin arreglar** al 2026-10-02: `inventoryService.syncShirtItemsForRetreat` cuenta
  solo `participant_shirt_size`, así que la cantidad requerida de la prenda de caminantes queda
  corta en retiros con caminantes importados.

---

## 23. El selector de archivos no abre: la ref quedó vieja por el hot-reload

**Síntoma**: el usuario pulsa "Elegir foto" / "Subir foto" y **no pasa nada**. Sin error en
consola. Ocurre **solo en local**; el mismo botón funciona en producción. Suele afectar a varios
botones a la vez, **incluidos los que nadie tocó ese día**.

**Causa**: el patrón `const inputRef = ref(); … inputRef.value?.click()` sobre un
`<input type="file" class="hidden">`. Cuando Vite reemplaza el componente en caliente, la
referencia puede quedar apuntando a un input **ya desconectado del DOM**, y `click()` sobre un
nodo desconectado **no hace nada y no lanza nada**. En producción no hay hot-reload; por eso ahí
nunca aparece. El mismo patrón falla además en Safari aunque no haya HMR: no abre el selector si
el input está en `display:none`.

**Diagnóstico, en este orden** — los dos primeros pasos son gratis y evitan tocar código:

```bash
# 1. ¿Cuánto lleva viva la pestaña? Si son horas, es esto casi seguro.
ps -o etime= -p $(lsof -nP -iTCP:5173 -sTCP:LISTEN -t | head -1)
# 2. ¿Falla también un control que nadie tocó? Si sí, es ambiental, no del código.
```

Recargar la pestaña (`⌘⇧R`) lo confirma en cinco segundos.

**Fix permanente** — un `<label>` que envuelve al input abre el selector por HTML, sin JS:

```vue
<label class="…clases del botón… cursor-pointer">
  <ImagePlus class="w-4 h-4 mr-2" />
  Elegir foto
  <input type="file" accept="image/*" class="sr-only" @change="onFileSelected" />
</label>
```

`sr-only` en vez de `hidden`: el input sigue renderizado (invisible), que es lo que Safari exige.
Y **sin** `:disabled` en el input — un input deshabilitado vuelve inerte a su etiqueta.

**Auditar el repo** — los que aún usan el patrón frágil:
```bash
grep -rn "\.value?\.click()" apps/web/src
```

**Casos**:
- 2026-08-31 `MemberPhotoDialog.vue` (foto de miembro) y `CommunityMeetingsView.vue` /
  `MeetingFormModal.vue` (foto de reunión). El dev server llevaba 3 h 37 min. Se persiguieron tres
  causas falsas —Safari, el `Slot` de `Button as-child`, file choosers colgados— antes de que el
  dato decisivo lo diera el usuario: *"el de la reunión tampoco funciona en local, pero en prod
  sí"*. Guard de regresión en
  `apps/web/src/components/community/__tests__/MemberPhotoDialog.test.ts`.
- Quedan seis botones de subida con el patrón frágil (importar participantes, adjuntos, avatar,
  memorias, chat, foto de reunión).

---

## 24. Un paquete de datos entero en un selector tumba Safari iOS

**Síntoma**: desde el iPhone, un paso del formulario **"no deja seleccionar"** el campo (el
desplegable se queda en *Cargando…* o abre una lista imposible de recorrer con el dedo) y al rato
**"se sale al inicio"**: la página vuelve a la portada y el avance se pierde. En una laptop el
mismo formulario va perfecto.

**Causa**: el campo carga un catálogo entero para pintar unas pocas opciones. El caso medido:
`import('country-state-city')` — la raíz del paquete importa sus tres assets, y `city.json` son
**7.7 MB con ~150 000 ciudades**. Abrir el paso descargaba **9.05 MB**. Dos consecuencias, que el
usuario cuenta como dos bugs distintos:

- mientras baja y se parsea, el `<Select>` está `disabled` → *"no me deja seleccionar el país"*;
- el pico de memoria basta para que **Safari mate la pestaña y la recargue** → *"se sale al inicio"*.

Safari no avisa de esto: no hay error en consola ni pantalla de error, la pestaña simplemente
vuelve a cargar. Y como en un escritorio sobra memoria y la red es rápida, no se reproduce.

**Fix** — importar sólo el trozo que se usa, y no ofrecer catálogos que el formulario no necesita:

```ts
// ❌ arrastra country + state + city (8.3 MB de JSON)
const { Country } = await import('country-state-city')

// ✅ sólo country.json (93 KB); lib/state son 542 KB
const { default: Country } = await import('country-state-city/lib/country')
```

`import type { ICountry } from 'country-state-city'` **sí** es seguro: los tipos se borran al
compilar. Lo que cuesta es el `import()` dinámico de la raíz.

**Segunda mitad del mismo síntoma**: aunque los datos ya estén cargados, un `Select` de reka-ui con
250 opciones es inservible en un teléfono. El wrapper de `@repo/ui` no incluye
`SelectScrollUpButton`/`SelectScrollDownButton`, así que en modo *item-aligned* **sólo son
alcanzables las ~19 opciones que caben en pantalla**; en escritorio no se nota porque el typeahead
del teclado salva la papeleta. Para listas largas usar
`apps/web/src/components/form/SearchableSelect.vue` (buscador que ignora acentos, lista en flujo en
móvil y flotante desde `md`, y `Escape` que cierra sólo el desplegable — sin `.stop` cierra el
`Dialog` que envuelve el formulario y el usuario pierde todo).

**Y la tercera**: si el formulario guarda borrador, restaurá también **el paso**, no sólo los
datos. Volver al paso 1 tras una recarga se lee como *"perdí todo"* aunque las respuestas estén
ahí (`loadDraft` en `ParticipantRegistrationView.vue`).

**Auditar el repo**:
```bash
# Imports dinámicos de paquetes conocidos por traer datos gordos
grep -rn "import('country-state-city')" apps/web/src

# Qué pesa de verdad cada asset del paquete
du -h node_modules/.pnpm/country-state-city@*/node_modules/country-state-city/lib/assets/*

# Selects con más de ~50 opciones que no usan SearchableSelect
grep -rn "SelectItem v-for" apps/web/src
```

**Medirlo antes de creerse el fix** — el peso se mide en el navegador, no leyendo el código:

```js
// Playwright: sumar el cuerpo de cada respuesta del propio origen entre dos pasos
page.on('response', async (r) => { bytes += (await r.body()).length })
```

Guards: `apps/web/tests/e2e/server-registration-mobile.spec.ts` (presupuesto de bytes del paso, en
iPhone 12 emulado) y `apps/web/src/components/form/__tests__/addressStepWeight.test.ts` (nadie
vuelve a importar la raíz del paquete).

**Casos**:
- 2026-09-03 registro de servidor en emaus.cc desde un iPhone — el paso «Dirección» descargaba
  9.05 MB por el selector de país. Fix: `lib/country` + `lib/state`, ciudad como texto libre
  (se eliminó `CitySelector.vue`) y `SearchableSelect`. El paso quedó en 0.67 MB.

**Relacionado**: #2 (Safari iOS blank page) — misma familia: lo que en escritorio es "un poco
pesado", en Safari iOS es una pestaña muerta.

---

## 25. La importación del Excel pierde gente en silencio

**Síntoma**: subís N filas y en el retiro aparecen menos. El endpoint responde 200 y el
`skippedCount` sale en 0 o en 1, así que nadie lo mira. Nadie avisa de las que faltan.

Son **cuatro causas distintas**, todas verificadas importando el export de la parroquia de
Veracruz (sep 2026). Conviene descartarlas en este orden.

### 25.1 Correos compartidos: N personas se funden en una

`importParticipants` busca por `LOWER(email)` dentro del retiro y, si encuentra, **actualiza en
vez de crear**; además hay índice único `UQ_participants_email_retreat` sobre `(email, retreatId)`.
En parroquias donde el coordinador inscribe a todos con su propio correo esto es masivo: 18
personas con `notengo@gmail.com` entran como **una sola**.

**Fix**: generá correos sintéticos únicos antes de importar (el celular sirve de base:
`2297003093@sincorreo.emaus.cc`) y guardá el original en `notas`. Dejá el correo compartido solo
cuando las filas son *la misma persona* repetida, que es como se reconcilian una cancelación y su
re-inscripción.

### 25.2 El retiro debe ser público o fallan TODAS las filas

`createParticipant` llama a `assertRetreatAcceptsRegistrations` en cada fila y **no hay excepción
para el import**. Con `isPublic = false` fallan las N filas con "El retiro no está abierto para
registro público". Tampoco acepta nada después de `endDate`.

### 25.3 `cannot start a transaction within a transaction`

`updateParticipant` dispara `void domainAuditService.logUpdate(...)` **sin await**, y la auditoría
escribe con `AppDataSource.getRepository(...)`, o sea la conexión compartida. Mientras ese save
sigue en vuelo, la fila siguiente abre su `AppDataSource.transaction` en `createParticipant` y
choca. El camino de *create* sí silencia su auditoría durante el import (`if (!isImporting …)`);
el de *update* no. Es una **carrera**: se reproduce con los mismos datos pero no siempre.

Solo muerde en la transición **update → create**. Dos updates seguidos no colisionan porque
`updateParticipant` no abre transacción (140 updates consecutivos, cero pérdidas).

**Reordenar el archivo NO alcanza**: el importador reordena las filas canceladas al principio, y
eso vuelve a crear la transición pase lo que pase. El workaround que sí funciona es **una sola
fila por persona** —la que decide su estado final, la activa gana sobre la cancelada—, con lo que
el camino de update no se usa y la carrera no tiene con qué chocar.

### 25.4 Camas inventadas y habitaciones mezcladas

`findAvailableBedByRoom` solo acepta una cama cuyo `defaultUsage` coincida con el tipo del
participante y, si no la encuentra, **crea una nueva** en esa habitación. Resultado: habitaciones
de 2 con 3 personas, y caminantes durmiendo con servidores.

**Fix**: no asumas el uso por módulo, derivá el de cada habitación del propio export (una cama por
ocupante asignado, con su tipo). Las parroquias usan un bloque de habitaciones para las
solicitudes de cuarto individual **de los dos tipos**.

### 25.5 Mesas fantasma: la columna `mesa` mezcla dos cosas

En el export de emaus.mx la columna `mesa` lleva **el número de mesa del caminante** (`01`-`17`)
y, para los servidores, **el nombre de su equipo de servicio** (`COMEDOR`, `SNACK`, `LOGISTICA`,
`CAMPANA`, `FINANZAS`...). El importador crea una `TableMesa` por cada valor distinto, así que los
nombres de equipo generan **mesas vacías** junto a las reales: en Veracruz salieron 27 mesas donde
había 17.

**Fix**: en la hoja curada, vaciar `mesa` cuando no sea numérica y mover el valor a `notas`.
Comprobá antes que ningún caminante tenga mesa no numérica (en Veracruz eran 23 filas, todas de
servidores). Los servidores con mesa numérica **sí** hay que conservarlos: con `tipousuario` 1 o 2
son líder y colíder de esa mesa.

### 25.6 El CSV es más frágil que el xlsx en la pantalla de importación

`parseCSV` en `ImportParticipantsModal.vue` tiene dos comportamientos que el camino xlsx no tiene:

- **Parte el archivo por `\n` antes de separar campos.** Un salto de línea dentro de un valor
  entrecomillado desplaza todas las columnas desde ahí. Hay que aplanar los valores a una línea.
- **`values[index] || null`**: el vacío se convierte en `null`, y el importador escribe ese NULL en
  columnas `NOT NULL` y la fila muere. En el xlsx el vacío llega como cadena vacía y entra sin
  problema. En Veracruz eran **272 celdas** obligatorias vacías (98 municipios, 89 estados...).

**Fix**: rellenar esas celdas con **un espacio**, no con un guion. `parseCSVLine` no recorta, así
que el espacio sobrevive al `|| null`, y el `str()` del mapeo lo deja en cadena vacía — mismo
resultado que el xlsx y sin basura visible en la pantalla. Si podés elegir, **importá el xlsx**.

### 25.7 Crear un retiro por SQL deja el retiro sin camas

`createRetreat` copia las camas de la casa a `retreat_bed` (vía `refreshRetreatBedsFromHouse`).
Una migración o un script que inserte el retiro **por SQL crudo se salta ese paso**, el retiro
nace sin mapa de camas, y el importador va creando una cama por cada habitación del Excel: en
Veracruz **139 camas inventadas**. Hay que replicar la copia a mano.

Y si la parroquia mezcló tipos en algunas habitaciones, la excepción va en `retreat_bed`
—que tiene su propio `defaultUsage`—, **no en la casa**: así la casa queda limpia y reutilizable
para el siguiente retiro. Sin eso quedaban otras 32 camas inventadas.

### 25.8 El correo del registro ya es de alguien del equipo

**Síntoma**: el archivo trae N filas, el import responde bien, y los caminantes son N−1 sin ningún
error. Nadie falta oficialmente: la persona **está** en el retiro, con otro sombrero.

`importParticipants` busca por `LOWER(email)` dentro del retiro y, si encuentra, actualiza la
ficha existente — pero le descuenta `type` al payload (`const { type, ...updateData }` en la rama
de update), así que **jamás cambia el rol** de la relación existente. Cuando el correo del registro
pertenece a alguien que ya está en el equipo (un servidor, un angelito `partial_server`), la fila
importa sobre esa ficha y la persona sigue en su lista original. Y si el registro era de OTRA
persona con el correo prestado (el angelito que llena el formulario de su invitado con su propio
correo), los datos del caminante —nombre incluido— pisan la ficha del miembro del equipo: mismo
patrón que el registro interno (ver `reference_email_is_global_participant_identity`).

Caso real: Buen Despacho II (oct 2026) — un angelito que había caminado la edición anterior se
registró de nuevo como caminante en el sitio de la parroquia; su fila importó sobre su propia
ficha de `partial_server` y el conteo quedó en 9 caminantes para 10 filas.

**Fix**: desde 2026-10-02 **el API salta la fila** cuando el rol que declara (`tipousuario`) cae
del otro lado de la línea caminante/equipo que el rol existente, y lo dice en el resumen del
import ("Omitidos: Fila N: el correo ya es de …"). La regla es una función pura,
`apps/api/src/services/importRoleConflict.ts`, con su test; `waiting`↔`walker` y
`server`↔`partial_server` no cuentan como conflicto, y una fila sin `tipousuario` tampoco (el
importador asume "server" por omisión, eso no es una declaración). `check-import.py --before`
avisa antes y `--after` verifica el **tipo**, no solo la presencia. La decisión sigue siendo
humana: ¿la misma persona cambiando de rol (cambiar el tipo a mano) o un correo prestado
(conseguir el correo real del caminante y editar el CSV)?

Desde 2026-10-08 el salto también aplica por **nombre**: una fila que nombra a otra persona
(primer nombre o primer apellido distinto, `isImportNameConflict` en
`apps/api/src/services/importEmailReuse.ts` — la misma regla de §25.9) se salta aunque el rol no
declare conflicto, porque una fila sin `tipousuario` no dispara el guard de rol y el update pisaba
la ficha igual — nombre, medicación y contactos de emergencia incluidos. El motivo del resumen
dice «…inscrito en este retiro…» para distinguirlo del de §25.9.

**Un correo prestado vuelve en cada export**: el sistema de la parroquia sigue teniendo el
prestado, así que la fila llega igual cada vez que se reimporta. Antes del guard del API, cada
reimport volvía a pisar la ficha del miembro del equipo — pasó dos veces en prod con el mismo
folio (1 y 2 oct 2026). Con el guard, esa fila se salta y **ya no actualiza nada**, pagos
incluidos. La parroquia no corrige su sistema, así que la corrección es nuestra: una línea en
`~/.config/emaus/parish-email-corrections.csv` (fuera del repo, lleva PII) que el conversor aplica
en cada export, solo mientras la fila siga trayendo el correo prestado. Formato y reglas en
`docs/features/parish-walker-import.md` § Correos prestados.

### 25.9 El correo ya es de alguien registrado fuera de este retiro

**Síntoma**: el import sale bien y una persona de **otro** retiro (o de la comunidad) aparece con
otro nombre, otra medicación u otros contactos de emergencia, o movida al retiro que se importó.

La rama de update de `importParticipants` solo busca el correo **dentro** del retiro. Si no lo
encuentra, la fila va a `createParticipant`, que lo busca en **todos** lados (el correo es la
identidad) y, si existe, hace `Object.assign` de todos los datos personales de la fila —salud y
contactos incluidos— sobre esa ficha y le cambia el `retreatId` al del import. Un admin del retiro
A pisaba la ficha médica de alguien del retiro B sin tener acceso a B, y la fila contaba como
«importada». §25.8 no lo ve: compara roles dentro del mismo retiro.

**Fix** (2026-10-07): antes de `createParticipant` el import hace la misma búsqueda global. Si la
fila nombra a otra persona —primer nombre o primer apellido distinto, sin importar mayúsculas ni
acentos (`isImportNameConflict` en `apps/api/src/services/importEmailReuse.ts`)— la salta con
motivo («el correo ya es de X, registrado fuera de este retiro, y la fila es de Y…»). Si es la
misma persona, la importa y la lista en el resumen bajo «Ya estaban registrados fuera de este
retiro…» (`reusedDetails`), para que la actualización de su ficha no sea silenciosa.

Falsos positivos esperables: apodos («Pepe» / «José») o nombre y apellido invertidos saltan la
fila; se corrige el nombre en el archivo y se reimporta. Tests: `importEmailReuse.simple.test.ts`
(la regla) e `importEmailReuseWiring.simple.test.ts` (el cableado en el loop, con el data source
mockeado: la suite con base real de `participantService.test.ts` no puede llamar al servicio).

### 25.10 El reimport regresa a «No» lo que se capturó en emaus.cc

**Síntoma**: *"marco Palancas solicitadas en Sí, en la tarde sigue bien, y al día siguiente
aparece No"*. Lo mismo con la beca (y su monto), el cuarto individual y las comidas (nº de
comidas del angelito, comida del viernes del servidor), que volvían a vacío.

En `mapToEnglishKeys` las columnas S/N se leían como `str(col) === "S"`: si **la columna no
existe**, eso da `false` (y las numéricas, `null`). La rama de update de `importParticipants`
sólo omite los `undefined`, así que cada reimport escribía `false`/`null` sobre todos los
caminantes ya inscritos. El export de la parroquia no trae palancas, beca, cuarto individual ni
comidas (se capturan aquí), y Buen Despacho se reimportó 7 veces entre el 1 y el 8 de octubre:
cada marca vivía hasta el siguiente reimport. Ni la auditoría lo ve:
el import no audita fila a fila (§25.3) y `palancasRequested` no está en los campos auditados.

**Fix** (2026-10-09): `optionalYesNo` en `mapToEnglishKeys` — columna ausente o celda en blanco =
sin dato (`undefined`), y un `S`/`N` explícito se sigue aplicando. Cubre `palancaspedidas`,
`becado`, `habitacionindividual` y `comidaviernes`. Las numéricas van con `optionalNumber`
(misma regla; presente pero ilegible → `null`): cubre `numerocomidas`. En la rama de **alta** las
S/N siguen empezando en `false`: con `null` la lista de participantes muestra «N/A» y su filtro
Sí/No es de igualdad exacta, así que un caminante nuevo desaparecería al filtrar «No»; las
comidas sí arrancan en `null`, que es su estado «sin capturar» legítimo. Tests:
`importKeepsInternalFields.simple.test.ts` (mapeo real, base mockeada) y el e2e «re-import keeps
palancas…» de `apps/web/tests/e2e/participant-csv-import.spec.ts` (API y base de dev: importa,
marca por `PUT`, reimporta con la forma del CSV de la parroquia y relee la ficha).

**Al agregar una columna S/N o numérica al importador**: si el dato también se captura en
emaus.cc, va con `optionalYesNo`/`optionalNumber`, no con `=== "S"` o `Number(col) || null`.
Diagnóstico por el dato: las horas de `POST /api/participants/import/<retreatId>` en
`/var/log/nginx/emaus-access.log*` (en UTC) contra el momento en que el usuario vio el cambio.

### Orden que funciona

1. Casa → 2. retiro (público) → 3. import → 4. `POST /retreats/:id/auto-assign-beds`.

Nunca `refreshBeds` ni auto-asignar **antes** del import: la asignación automática por edad
reparte a todos y **borra las habitaciones que ya venían en el Excel**. El auto-assign posterior
sí es seguro: salta a quien ya tiene cama.

### Regla dura

**Contá los participantes después de importar y compará contra las filas.** El importador informa
lo que saltó, pero no lo grita, y las causas de arriba fallan en silencio.

**Auditar el repo**:

```bash
grep -n "LOWER(participant.email)" apps/api/src/services/participantService.ts   # 25.1
grep -n "assertRetreatAcceptsRegistrations" apps/api/src/services/participantService.ts  # 25.2
grep -n "void domainAuditService.logUpdate" apps/api/src/services/participantService.ts  # 25.3
grep -n "createRetreatBedForRoom" apps/api/src/services/participantService.ts    # 25.4
```

**Casos**: Veracruz XXIII, sep 2026 — 213 filas de export, 41 compartiendo 8 direcciones; 31
personas se habrían perdido por 25.1 y 2 más por 25.3.

**Nota**: la fixture del e2e (`apps/web/tests/e2e/fixtures/participant-import-sample.csv`) no tiene
columnas de sacramentos ni `habitacionindividual`, así que esos caminos no se ejercitan. Y el
mapeo de sacramentos busca las claves en inglés (`sacramentobaptism`) mientras los export legados
las traen en español: hay un conversor en `scripts/convert-parish-registrations.py` que ya emite
las inglesas, así que si se unifica hay que tocar los dos a la vez.

## 26. La vista montada sigue en el skeleton: falta `flushPromises`

**Síntoma** (tests del web, Vitest): un test que monta una vista falla con
`Error: Cannot call trigger on an empty DOMWrapper` o con `Cannot read properties of undefined`
al indexar `findAll(...)`. El elemento **existe** en la app real y `w.html()` lo muestra si lo
imprimís desde otro test del mismo archivo. Lo delator: los tests que **no** esperan nada tras
`mount()` pasan, y los que hacen `await nextTick()` fallan.

**Causa**: el `onMounted` de la vista es `async` y levanta un flag de carga:

```ts
onMounted(async () => {
  loading.value = true
  try { await participantStore.fetchParticipants() } finally { loading.value = false }
})
```

`await nextTick()` cede **un** tick de microtareas: el `loading = true` ya se aplicó pero el
`finally` todavía no corrió, así que el template está en la rama del skeleton
(`<div v-if="loading">`) y la tabla real no existe en el DOM. El mensaje de VTU no menciona el
skeleton, así que se busca el error en el selector, en el mock o en el markup — donde no está.

**Fix en el test** — esperar todas las promesas pendientes, no un tick:

```ts
const w = mountView(walkers);
await flushPromises();          // ✅ el finally corre, loading vuelve a false
await w.find('button[title="Ordenar por mesa"]').trigger('click');
```

`nextTick()` alcanza para lo que ya está renderizado (un click, un `v-if` que depende de un ref
local), y de hecho los tests de búsqueda de esa misma vista lo usan sin problema: el input vive
**fuera** del bloque de `loading`. La regla corta: si el elemento está dentro de una rama que
depende del flag de carga, `flushPromises`.

**Auditar el repo** — vistas cuyo `onMounted` async mueve un flag de carga:
```bash
grep -rlZ "onMounted(async" apps/web/src/views | xargs -0 grep -l "loading.value = true"
```

**Bonus de la misma familia** — la celda de nombre de las tablas de participantes trae el avatar
de iniciales dentro del `<td>`, así que `td:nth-child(2)` devuelve `"AGAna García"` y la
comparación falla por dos letras. El nombre se lee del `span`:

```ts
const names = w => w.findAll('tbody tr').map(r => r.find('td:nth-child(2) span').text().trim());
```

**Casos**:
- 2026-09-06 — `BagsReportView.test.ts` (ordenamiento por mesa/nombre/apellido/talla): 12 tests
  nuevos en rojo, todos con el mismo mensaje de DOMWrapper vacío; el ordenamiento estaba bien
  desde el principio. Otros 5 fallos del mismo lote eran el avatar de iniciales.

**Detalle**: `docs/features/bags-report.md` § Tests.

---

## 27. `import.meta.url` no es una URL file: bajo `src/test/`

**Síntoma**: un test de Vitest que lee un archivo del repo (un guard de código, un HTML) muere
antes de correr ningún caso con `Serialized Error: { code: 'ERR_INVALID_URL_SCHEME' }` apuntando
a la línea del `fileURLToPath`. El **mismo patrón funciona** en un test de otra carpeta.

**Causa**: para los archivos bajo `apps/web/src/test/` —la carpeta del `setupFiles`— Vitest no
entrega `import.meta.url` como `file://`, así que `fileURLToPath()` lo rechaza. En
`src/components/**/__tests__/` el mismo código resuelve bien; no es el patrón, es la ubicación.

**Fix** — `__dirname`, como los tests vecinos de esa carpeta (`indexHtmlSeo.test.ts`):

```ts
// ❌ revienta en src/test/
const SRC = fileURLToPath(new URL('..', import.meta.url));

// ✅
const SRC = resolve(__dirname, '..');
```

Nada que ver con la prohibición de `__dirname` en `apps/api`, que es por el bundle ESM de
producción: en un test de Vitest no hay bundle.

**Casos**: 2026-09-07 `src/test/bootPayload.test.ts`.

---

## 28. El PDF pierde las imágenes que van pegadas al texto

**Síntoma**: el usuario compara el `.docx` original con el PDF que baja la app y faltan fotos.
No falta ninguna en concreto: **algunas** salen y otras no, sin patrón aparente para quien mira.
En las preparaciones llegaban 4 de 13. Ningún test en rojo, ningún error en consola.

**Causa**: el markdown que salió de convertir un `.docx` deja la imagen pegada al párrafo, sin
línea en blanco. marked entonces **no** emite un bloque `image`: la mete dentro del `paragraph`
(o del `heading`, en `## ![](…)`). Un renderizador que sólo dibuje el párrafo cuyo único token es
la imagen se salta todas las demás, y `flattenInline` las tira sin ruido porque el único texto de
un token `image` es su `alt`, vacío en estos documentos.

Las que sobreviven son justo las que quedaron con una línea en blanco a cada lado — de ahí que
parezca aleatorio.

**Fix**: partir el bloque en tramos por sus tokens `image` y dibujar cada tramo en orden;
recortar los blancos del tramo que sigue a una imagen o el rótulo pierde su sangría.
`drawParagraphBlock` / `drawHeadingBlock` en `apps/web/src/utils/markdownToPdf.ts`.

**Auditar el repo**:

```bash
# ¿Alguna plantilla tiene una imagen pegada a texto (sin línea en blanco)?
grep -n -A1 '^!\[' apps/api/src/data/preparation-docs/*.md | grep -v '^--$' | grep -B0 '\S'
# ¿Cuántas imágenes llegan de verdad al PDF? (ojo: >= , nunca ==)
grep -c '/Subtype */Image' salida.pdf
```

**Casos**: 2026-09-07, `apps/web/src/utils/markdownToPdf.ts` — 9 de 13 imágenes perdidas en los
documentos de las preparaciones durante tres semanas.

**Detalle**: skill `printable-documents` (por qué el conteo de `/Subtype /Image` engaña: jsPDF
deduplica imágenes idénticas y añade una máscara por cada PNG con alfa) y
`docs/features/retreat-preparations.md`.

## 29. El error que no dejó rastro: la petición nunca llegó

**Síntoma**: alguien reporta un error en una pantalla pública —típicamente con captura— y en el
servidor **no hay nada**: ni 4xx, ni 5xx, ni una línea en el access log. El mensaje suele ser
genérico ("An unexpected error occurred"). Casi siempre desde un móvil, y a menudo con la pantalla
llevando mucho tiempo abierta.

**Causa**: la petición no obtuvo respuesta. Safari de iOS mata la conexión de una pestaña que
estuvo suspendida, así que el primer XHR después falla al instante sin salir del teléfono; la red
del móvil que se cae hace lo mismo. En axios eso es un error **sin `response`**, y todo código que
lee `error.response?.data?.message` cae a su fallback.

Antes de teorizar, dos comprobaciones que descartan medio árbol:

```bash
ls /var/log/nginx/                 # el vhost escribe en emaus-access.log, NO en access.log
sudo grep <la-ruta> /var/log/nginx/emaus-access.log | tail
```

Buscar en el `access.log` genérico devuelve vacío **siempre**, y eso se lee como "no llegó" sin
haberlo comprobado. Si de verdad no aparece, quedan dos culpables fuera del API: el teléfono y
Cloudflare (un 403/challenge no toca el origen y solo se ve en Security Events).

**Fix** — en el cliente, `apps/web/src/services/apiError.ts`:

```ts
if (isNetworkError(error)) …                          // no hubo respuesta
await retryOnceOnNetworkError(send, { onRetry })      // repetir UNA vez
wasRetriedAfterNoResponse(error)                      // ¿viene del segundo intento?
```

El reintento solo en operaciones repetibles sin duplicar, y **un 409 del segundo intento no se
anuncia como éxito**: suele significar que el primero entró, pero con un correo compartido la fila
puede ser de otra persona.

**Y que la próxima deje rastro**: `POST /api/telemetry/public/client-error` escribe una línea
`[CLIENT ERROR]` en el log del API (público, exento de CSRF porque `sendBeacon` no pone
cabeceras, sin escribir en la base). Se reportan solo los fallos de los que no queda constancia.

```bash
grep '\[CLIENT ERROR\]' ~/.pm2/logs/emaus-api-error.log | tail
```

**Casos**: 2026-09-08, confirmación de registro de servidor desde un iPhone (iOS 18.7) con la
pantalla 70 minutos abierta; la persona se fue a registrarse desde una computadora.

**Detalle**: `docs/features/retreat-form-validation-and-error-messages.md` §4; rutas de logs en el
skill `infra-remota`.

---

## 30. Una clave de i18n inexistente pasa verde en toda la suite

**Síntoma**: en producción se ve la ruta de la clave en pantalla
(`serverRegistration.toasts.algo`) en lugar del texto. Ningún test falló.

**Causa**: `apps/web/src/test/setup.ts` mockea `vue-i18n` con `t: (key) => key`. Un `t()` con una
clave mal escrita, o que quedó apuntando a un bloque que se movió de sitio, devuelve la clave —que
es exactamente lo que el test espera ver— y pasa. El mock no puede distinguir una clave buena de
una inexistente: para él todas son iguales.

**Fix**: un guard que lea el archivo fuente y resuelva cada clave contra los dos locales.
`apps/web/src/views/__tests__/participantRegistrationI18nKeys.test.ts` es la plantilla:

```ts
const keys = [...source.matchAll(/\$?t\(\s*'([a-zA-Z0-9_.]+)'/g)].map((m) => m[1]);
// cada clave tiene que resolver a string en es.json Y en en.json
```

Va con un caso que comprueba que se encontraron claves: si el regex deja de casar, la aserción
sobre el conjunto vacío pasaría igual.

**Auditar el repo**: mover un bloque de claves de sitio es el disparador típico —
`grep -rn "t('<prefijo-viejo>" apps/web/src` después de cualquier reorganización de locales.

**Casos**: 2026-09-08, al mover `emailLookup.errors` → `errors` en el registro público.

---

## 31. Un módulo con `import.meta` es invisible para Jest — y su lógica nunca se prueba

**Síntoma**: al escribir el primer test de un módulo del API, Jest falla antes de correr nada:

```
Test suite failed to run
Jest encountered an unexpected token
  > 2 | import { BaseMigrationManager } from './base-migration-manager';
```

El cursor apunta a un `import` normal, así que parece un problema de configuración de rutas. No lo
es: el módulo importado —o alguno de los suyos— usa **`import.meta`**, que la transformación a
CommonJS de ts-jest no puede parsear. El caso típico es el par que reconstruye `__dirname` en ESM:

```ts
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
```

**Cómo comprobarlo**: `grep -rln "import\.meta" apps/api/src --exclude-dir=tests`. A 2026-09-08
son dos archivos: `index.ts` y `database/base-migration-manager.ts`.

**Lo que de verdad importa no es el error, es lo que el error esconde.** Un módulo que Jest no
puede importar es un módulo que **nadie testea**, y eso no se nota: no hay rojo, no hay cobertura
que baje, simplemente ningún test lo menciona jamás. `base-migration-manager.ts` —el runner que
aplica todas las migraciones— estuvo así desde siempre, y ahí vivía el bug de que el runner
ignoraba el `transaction = false` de cada migración (ver skill `sqlite-migrations`).

**Fix**: sacar la lógica pura a un módulo propio, sin `import.meta`, e importarlo desde el módulo
ESM y desde el test. Es lo que hace `database/transaction-policy.ts`. El módulo ESM en sí sigue
sin poder importarse, así que su **cableado** se comprueba leyendo el fuente
(`migrationRunnerTransactionFlag.test.ts`, capa 3).

> Y la lección que va con esto: **un guard que lee texto no prueba comportamiento.**
> `sqliteSafePattern.simple.test.ts` exigía `transaction = false` en cada migración con
> `DROP TABLE` y llevaba meses en verde mientras el runner ignoraba la propiedad. Un guard de
> texto sirve para fijar una convención; no para creer que la convención hace algo. Si el
> comportamiento se puede ejecutar, tiene que haber un test que lo ejecute — aunque haya que
> extraer un módulo para conseguirlo. Ver también el *antipatrón del mirror* en
> `timezone-handling`: el test que replica la implementación en vez de llamarla.

## Cómo agregar un bug nuevo a este skill

Cuando descubras un bug recurrente:

1. Agregá una fila en la **tabla del índice** con el síntoma exacto que el usuario reporta.
2. Agregá una sección numerada con: **Síntoma**, **Causa**, **Fix** (código), **Auditar el repo** (grep), **Casos** (fecha + archivo), **Detalle** (link a skill o `CLAUDE.md`).
3. Si el bug merece más de 100 líneas o tiene flujo de recuperación complejo, creá un skill dedicado y aquí dejá solo el resumen + link.
4. Guardá una memoria de feedback en `~/.claude/projects/-Users-lbolanos-Developer-personal-emaus/memory/` para que persista entre sesiones.
5. Si afecta el código activamente (no solo es histórico), también documentalo en `CLAUDE.md` para que se cargue en cada sesión sin necesidad de invocar el skill.

## Skills relacionados (detalle profundo)

- `safari-ios-compatibility` — full detalle del bug Safari iOS.
- `sqlite-migrations` — patrón seguro de recreate-table, recuperación, plantillas.
- `timezone-handling` — helpers, patrón configurable por casa+retiro, tests TZ-aware.
- `vue-best-practices` — Composition API, `<script setup>`, TypeScript.
- `vue-pinia-best-practices` — stores, reactividad, setup pattern.
- `webapp-testing` — Playwright local, screenshots, logs.
- `security-best-practices` — CORS, XSS, CSRF, rate limiting, OWASP Top 10.

<!-- El #31 ("Un módulo con `import.meta` es invisible para Jest") vive en master, de otra rama.
     Esta sección arranca en 32 para no colisionar al fusionar. -->

## 32. Un mismo campo con varios criterios que se contradicen

**Síntoma**: dos pantallas discrepan sobre el mismo registro. El usuario lo cuenta como *"aquí me
dice que ya recibió y en la ficha dice pendiente"*, o *"el total no me cuadra con los que veo en
la lista"*. Nada falla: cada pantalla es coherente consigo misma.

**Causa**: una columna de texto libre que en la práctica guarda un dato estructurado, y cada sitio
que la lee inventó su propia interpretación. Caso real (`retreat_participants.palancasReceived`,
columna `TEXT` cuyo placeholder invitaba a mezclar — *"Cantidad o descripción de palancas
recibidas"*), con **tres** criterios vivos a la vez sobre las mismas filas:

| Dónde | Criterio | Con `"tres cartas de su mamá"` |
| --- | --- | --- |
| `EditParticipantForm.vue` | `Number(raw) > 0` | «Pendiente» (NaN > 0 es false) |
| `RetreatDashboardView.vue` (recibidas) | texto no vacío | «Recibidas» |
| `RetreatDashboardView.vue` (total) | `parseInt`, NaN suma 0 | no la cuenta |

Los tres son defendibles por separado. Juntos, la misma ficha está recibida y pendiente al mismo
tiempo, y desaparece del total sin que nadie lo note.

**Cómo encontrarlos**: buscar todos los lectores del campo, no sólo el que reportaron.

```bash
grep -rn 'palancasReceived' apps/web/src apps/api/src packages | grep -v '\.test\.'
```

Si aparecen dos expresiones distintas para decidir lo mismo (`Number(x) > 0`, `x.trim() !== ''`,
`parseInt(x)`), ya hay bug aunque nadie lo haya reportado todavía.

**Fix**: un helper compartido en `@repo/utils` y **todos** los lectores llamándolo. No basta con
crear el helper: si los sitios viejos siguen con su expresión, sólo se añadió un cuarto criterio
— y es fácil darlo por hecho al escribir el resumen (memoria:
`feedback_verify_summary_claims_against_diff`).

Tres decisiones que importan al escribirlo:

1. **Estricto, no permisivo.** `parsePalancasCount('3 de la mamá')` devuelve `null`, no `3`. Un
   `parseInt` laxo *parece* más útil y es justo cómo nace el criterio siguiente.
2. **"Sin capturar" es un estado propio.** `unknown` (hay texto que no se puede leer) no es `none`
   (no ha recibido). Colapsarlos es el bug original. Cuatro estados, no tres.
3. **Migrar el dato sin tocarlo.** Columna nueva `palancasReceivedCount` (integer) y backfill que
   rellena sólo donde el texto es un entero limpio, deja `NULL` el resto y **no reescribe el
   texto**. Así el backfill no puede perder información y correrlo dos veces no cambia nada
   (`WHERE palancasReceivedCount IS NULL`, que además protege una corrección manual posterior).

**El test tiene que incluir el caso que discrimina.** Un fixture con `"tres cartas de su mamá"`
pasa igual con el criterio estricto y con el laxo, porque `parseInt` da `NaN` en los dos. El que
separa un criterio del otro es **un texto que empieza con dígito** (`"3 de la mamá"`). Verificado
con un control negativo: relajando el helper a propósito, el test que sólo tenía la prosa siguió
verde y el que tenía `"3 de la mamá"` se puso rojo. Corolario general: **un fixture que no
distingue las dos implementaciones no prueba el criterio**, aunque el test se llame como si lo
hiciera.

> **Al desplegar**: unificar criterios cambia algún número que el usuario ya conocía. Avisarlo y
> mostrar el desglose de la diferencia (aquí, un contador aparte de "Cartas sin capturar"); si no,
> el número correcto se lee como un bug nuevo.

Guards: `apps/api/src/tests/services/palancasMilestone.test.ts` (el helper),
`apps/web/src/components/__tests__/palancasSingleCriterion.test.ts` (que formulario y dashboard
coincidan sobre las mismas fichas),
`apps/api/src/tests/migrations/addPalancasCountAndThreshold.test.ts` (el backfill no pierde nada).

**Casos**:
- 2026-10-01 — el roster del retiro "no cuadraba" entre entornos: 42 por SQL crudo y 37 por el
  API, con la misma base debajo. `GET /participants` excluye `isCancelled = 1` y
  `dataDeletedAt IS NOT NULL`; un `SELECT COUNT(*)` sin esos filtros los cuenta. Los 4 de la
  diferencia: 3 servers cancelados (idénticos en ambos entornos) y 1 angelito cancelado esa
  misma tarde directo en prod, que la dev clonada antes no conocía. Contar rosters por SQL
  exige los mismos filtros que el API, o el diff entre entornos inventa divergencias.

## 33. El hover deja el item "seleccionado": focus compartido entre mouse y teclado

**Síntoma**: al pasar el mouse por un item del sidebar, se ve igual que el item activo, y al sacar
el mouse el estilo queda pegado — el item parece seleccionado aunque no lo esté (solo Escape lo
limpiaba).

**Causa**: cada item tenía `@mouseenter="setFocusedIndex(item)"` pero **ningún `@mouseleave`**
limpiaba el índice. Ese índice alimenta la prop `isFocused`, cuyo estilo (`ring-2 ring-blue-500
ring-offset-2 …`) es **idéntico al del item activo**. El `focusedIndex` existe para la navegación
por teclado; el mouseenter solo pretendía que las flechas continuaran desde el item bajo el cursor.
Ningún test lo vio: `Sidebar.test.ts` mockea `SidebarMenuItem` entero, y el mock de `@repo/ui`
acepta cualquier prop (ver #4).

**Fix**: separar la fuente del focus (`focusSource: 'mouse' | 'keyboard' | null` en `Sidebar.vue`):

- el anillo se pinta **solo** cuando `focusSource === 'keyboard'` — el hover ya tiene sus propios
  `hover:` styles y no debe confundirse con el activo;
- `mouseenter` marca `'mouse'` y `mouseleave` limpia el índice **solo si** la fuente es mouse, de
  modo que el foco de teclado sobrevive al paso del mouse;
- `navigateUp`/`navigateDown`/búsqueda marcan `'keyboard'`; Escape/cerrar limpia a `null`.

**Guard**: `apps/web/src/components/__tests__/SidebarFocusState.test.ts` monta el Sidebar con el
`SidebarMenuItem` **real** (sin el mock) usando un stub de `router-link` que soporta el slot custom
`{ href, navigate, isActive }` — el stub default de VTU no provee el scope del slot y el `<a>` del
item no renderiza. Dos trampas del fixture: pasar la **pinia poblada** a `createTestWrapper` (si no,
monta con stores vacíos y no hay items de retiro) y un user con rol `superadmin` —
`filteredMenuSections` filtra los items con `permission` leyendo `auth.userProfile.roles` directo,
no el composable.

**Caso**: 2026-09-12 — «al hacer mouseover un item queda igual que el que está seleccionado y queda
seleccionado al salir del mouseover». Verificado en navegador: tras el fix, el único item con anillo
es el activo.

## 34. Secuencias: paso vencido, pausa y bandeja "vacía"

**Síntoma**: "al ejecutar no se crean los del primer paso", "si está apagada, ¿por qué veo
programados?", "veo 58 en Programados y 0 en la bandeja". Costó un día entero (2026-10-01/02, Buen
Despacho, "Ultimo Prendas"): tres respuestas de "es así por diseño" mientras el coordinador
duplicaba la secuencia para reintentar y terminaba con envíos dobles.

**Lo que pasa en cada caso** (motor en `apps/api/src/services/messageSequenceService.ts`):

| Lo que ve | Causa |
| --- | --- |
| Un paso "X días antes/después del retiro" sin mensajes | Su fecha ya pasó al enrolar: el guard M2 (`isRetroactiveAtEnroll`) no lo materializa solo, ni el cron ni la activación. Desde M5 "Ejecutar ahora" lo **pregunta** (diálogo "Pasos con fecha pasada") |
| Programados con la secuencia apagada | Apagar = **pausa**, no cancela: las `pending` se quedan y vuelven a correr al reactivar. Desde `0285ae4c` Programados las oculta por defecto ("N en pausa" en la tarjeta, "Ver pausados") |
| Bandeja en 0 con mensajes en cola | La bandeja oculta lo de secuencias apagadas (filtro *Activos*) y no lo cuenta en la pestaña; se puede despachar a mano igual. Desde M5 lo avisa |
| "Dupliqué y ejecuté" | La copia tiene `stepId` nuevos: parte de cero, su paso vencido se suprime igual, y si ambas quedan activas **cada persona recibe todo dos veces**. Nunca duplicar para reintentar |

**Verificar por el dato, no por el código**: "Detalle por paso" en la tarjeta (dónde está cada paso:
en cola / enviados / programados / "la fecha ya pasó"), o por API
`GET /message-sequences/retreat/:id/scheduled?sequenceId=…&status=pending,queued,sent`.
En `schedule-preview` la supresión es `past[]`; un `null` en `dates` es que falta el ancla del
disparador, no supresión.

**Mandar ya un paso vencido SIN M5** (prod hasta desplegar la rama `sequence-past-steps`): offset
temporal a futuro → `PUT` → `POST …/run` (materializa) → `POST /message-sequences/steps/:stepId/reschedule
{"immediate": true}` (encola ya) → `PUT` restaurando el offset. La idempotencia (`stepId:participantId`
sobre TODAS las filas, sent incluidas) evita duplicar a quien ya lo recibió.

**De Programados a la bandeja**: el cron `0 * * * *` (`startScheduledTasks`) hace `enrollAll` +
`processDue`; un paso a las 9:00 sale en la corrida de las 9:00 (una corrida perdida no pierde el
mensaje: lo toma la siguiente). El WhatsApp entra con el texto **congelado** en ese momento
("Renovar con plantilla actual" lo refresca). **En dev el cron solo corre con la Mac despierta**: si
"no pasó nada a la hora", busca `⏰ Sequences` en el log del API antes de sospechar del código.

## 35. Vitest no limpia los mocks entre tests: `not.toHaveBeenCalled()` falla con llamadas de otro test

**Síntoma**: un assert `expect(fn).not.toHaveBeenCalled()` falla "demostrando" llamadas que el test
no hizo, o `toHaveBeenCalledTimes(n)` cuenta de más. Corriendo el test aislado (`-t`) pasa; dentro
del archivo completo falla — las llamadas que muestra son de un test previo del mismo archivo.

**Causa**: la config de vitest del web **no activa `clearMocks`** (verificado: ni en
`apps/web/vite.config.*` ni en `src/test/setup.ts` — a diferencia de Jest, donde las configs suelen
traerla). Los `vi.fn()` de un `vi.mock` de módulo retienen su historial de llamadas entre tests del
mismo archivo, y como el montaje inicial de la vista ya dispara fetches, el mock llega "sucio" al
test que quiere afirmar ausencias.

**Fix**: `mockClear()` manual justo antes del acto que se va a afirmar, no antes del mount:

```ts
apiMod.updateMessageSequence.mockClear();
await wrapper.vm.toggleActive(SEQ); // el acto bajo prueba
expect(apiMod.updateMessageSequence).not.toHaveBeenCalled();
```

Los tres sabores, para no confundirlos:

- `mockClear()` — borra el historial de llamadas. El que va para asserts de ausencia.
- `mockReset()` — además quita la implementación: el `mockResolvedValue` que puso un test previo
  deja de valer y el siguiente que lo espere recibe `undefined`. Usar solo si eso se quiere.
- `mockRestore()` — restaura un **spy** a la función original (ver la memoria de Jest:
  `clearAllMocks()` NO restaura spies; para eso es `restoreAllMocks()`).
- `vi.restoreAllMocks()` — desde Vitest 3 solo restaura lo creado con `vi.spyOn()`: **ya no borra el
  historial de los `vi.fn()`** (en Vitest 1 sí). Un `afterEach` que quiera las dos cosas llama también
  a `vi.clearAllMocks()`.

**Por qué no activar `clearMocks: true` global de una vez**: movería el comportamiento de toda la
suite en un solo paso y cualquier test que hoy cuente con el mock ya cargado por el mount cambiaría
de resultado. Si se activa algún día, correr la suite completa antes.

**Caso**: 2026-10-06, test D2 de `MessageSequencesView` — el toggle de desactivar con confirmación
afirmaba que `updateMessageSequence` NO salía antes de aceptar el modal, y el mock traía la llamada
del `saveDraft` de un test anterior.

## 36. Un permiso RBAC recorta campos y el formulario oculta la sección

**Síntoma**: un usuario con rol operativo (communications, coordinator…) reporta que al editar una
ficha le falta una sección completa — contactos de emergencia, notas, medicación — que otro usuario
sí ve. Sin error en consola ni en el log del servidor; el resto de la ficha funciona.

**Causa**: el servidor recorta campos del payload según permisos y el frontend hace `v-if` sobre
esos campos: la sección ni se renderiza. No es bug del formulario, es el gate server-side
funcionando. Hoy hay dos gates de este tipo:

- `participant:health` → `stripSensitiveHealthFields` (contactos de emergencia, notas, medicación,
  dieta, discapacidad). `EditParticipantForm.vue` oculta "Datos de contacto y emergencia" cuando
  `emergencyContact1*/2*` no vienen; los campos sueltos del formulario (`notes`, medicación) los
  quita `isColumnAllowed` en `ParticipantList.vue`.
- `participant:viewScholarshipAmount` → `stripScholarshipAmount`.

**Diagnóstico**:

1. Qué permiso cubre el campo que falta (`docs/features/participant-health-permissions.md`).
2. Qué roles tiene el usuario — globales **y** del retiro: `getUserPermissions` combina ambos, un
   rol retreat-scoped también resuelve permisos.
3. Por el dato, no por `migration:show`: fila en `role_permissions` de una copia read-only de la
   DB (nunca sqlite3 sobre la viva).

**Fix**: si el rol lo necesita operativamente, migración data-only que conceda el permiso — ver
`20261007100000_GrantParticipantHealthToCommunications.ts` (idempotente, `down()` selectivo, test
del rango exacto de la concesión en `grantParticipantHealthToCommunications.simple.test.ts`). Al
conceder lectura, revisar también el gate de escritura del mismo campo: antes del 2026-10-07
quien no podía leer salud sí podía escribirlo si lo mandaba explícito en el body.

**Variante — al guardar sale "No tienes permiso para modificar datos de salud ni contactos de
emergencia"**: es el 403 de `updateParticipant`, que trae en `fields` los campos rechazados y no
guarda nada. El usuario no tiene `participant:health` y alguna pantalla le dejó editar uno de esos
campos. El fix va en esa pantalla (filtrar por permiso, como `isColumnAllowed`, o contra las
columnas ya filtradas, como `BulkEditParticipantsModal`), no en el API. El
caso original: `CancellationAndNotesView` y `NotesAndMeetingPointsView` pasaban `notes` en las
columnas del formulario, que se saltaban el filtro; antes del 403 la nota se perdía con un 200.
Un campo vacío (`null`/`''`) también dispara el 403, y está bien: en esa ruta `validateRequest`
no reemplaza el body, el servicio recibe el `null` crudo y vaciaría la columna.

**Caso**: 2026-10-07 — communications (retreat-scoped, Buen Despacho) no veía los contactos al
editar en la vista Palancas; el diseño de 20260914 excluía al rol a propósito y la operación
necesitaba lo contrario.

## 37. La foto no sube por tamaño, o sube y sale cortada en cuadrado

**Síntoma**: "no se pueden subir fotos de más de X MB", "dice que supera los 2MB/5MB", "desde el
celular no sube ninguna foto", o la foto sí sube pero en el visor sale **recortada en cuadrado** y
borrosa: en una foto de grupo faltan las personas de las orillas.

**Causa**: dos defectos que suelen ir juntos en cada subida de imagen nueva:

1. **El límite del cliente no coincide con el del servidor.** El servidor acepta como máximo
   **2 MB binarios** (`imageService.base64ToBuffer`), y el data-URI se corta además en el schema
   (`createRetreatMemoryPhotoSchema`: 4 M caracteres). Una foto de celular pesa de 3 a 8 MB. Un
   formulario que anuncia más de 2 MB, o que sube el archivo crudo, falla siempre.
2. **`imageService.processAvatar` recorta a un cuadrado de 512 px** (`fit: 'cover'`). Es para
   caras; cualquier otra foto que pase por ahí pierde los costados. En modo base64 (dev local) no se
   procesa nada, así que **en local se ve bien y en prod sale cuadrada**.

**Fix**: en el cliente, `resizeImageToDataUrl(file, { maxSide })` de
`apps/web/src/utils/imageResize.ts` antes de subir (JPEG; ya resuelve la CSP sin `blob:` y el WebP
falso de Safari), con `PHOTO_MAX_SIDE` y `MAX_PHOTO_SOURCE_BYTES` del mismo módulo. En el servidor,
para lo que no es una cara, `processPhoto` (fotos de evento) o `processFlyerAsset`, que comparten
`processWithoutCrop` (`fit: 'inside'`, sin agrandar).

**Auditar el repo** (con `/usr/bin/grep`: el `grep` de la shell de Claude se salta en silencio los
archivos con bytes NUL, y `retreatMemoryService.ts` los tiene):

```bash
/usr/bin/grep -rn "processAvatar(" apps/api/src --include='*.ts' | /usr/bin/grep -v tests
/usr/bin/grep -rn "readAsDataURL\|2 \* 1024 \* 1024" apps/web/src --include='*.vue' | /usr/bin/grep -v __tests__
```

Hoy (2026-10-19) `processAvatar` queda solo en el avatar de usuario y la foto de rostro del miembro
(correcto: son caras). Fotos del recuerdo y de reunión ya van por `processPhoto`, y el fondo del
volante y la foto de perfil (`AvatarUpload.vue`) ya se reducen en el navegador. El comando de
arriba debe listar solo el `readAsDataURL` de `PhotoAssignmentDialog.vue` (el servidor acepta
10 MB) y el de `AiChatWidget.vue` (reduce por su cuenta).

**Para una cara, reducir a 512 px de lado mayor** (el default de `resizeImageToDataUrl`), no a 1600:
`processAvatar` solo recorta si el ancho pasa de 512, así que con 512 el servidor la guarda tal cual
y no agranda el lado corto.

**Si la imagen puede traer transparencia** (fondos, logos), reducir solo lo que pase de
`SERVER_MAX_IMAGE_BYTES` y mandar lo demás tal cual con `readAsDataUrl`: la reducción produce JPEG
y pinta de negro lo transparente, mientras que el WebP del servidor lo conserva.

**Comprobar en prod por el dato**: bajar un objeto del prefijo con `aws s3 cp … --profile emaus`
a un temporal y medirlo con `sips -g pixelWidth -g pixelHeight`. 512×512 = pasó por el recorte.

**Casos**: 2026-10-19 — foto de perfil (`specs/avatar-photo-resize/`) y fondo del volante de la
comunidad (`specs/flyer-background-resize/`): 2 MB en el navegador; el servidor estaba bien. Ese mismo día, fotos de reunión de la comunidad (`specs/meeting-photo-resize/`): 2 MB en
el navegador y cuadrado de 512 en S3; 12 objetos en `community-meetings/`. Ese mismo día, fotos del recuerdo del retiro: el formulario decía "máx. 5MB", el servidor
cortaba en 2 MB y las 10 fotos de `retreat-memories/` eran de 512×512. Spec y decisiones:
`specs/memory-photo-resize/`.

## 38. Alta de miembro de comunidad que choca por teléfono

**Síntoma**: al importar miembros desde un retiro (o en cualquier alta de `community_member`) sale
«Request failed with status code 500». Mirando la comunidad, **una parte sí entró**. O el admin
reporta que «no le deja» agregar a alguien.

**Causa**: cada comunidad admite **un miembro por teléfono** (últimos 10 dígitos). Lo impone el
trigger `trg_cm_phone_uniq_insert` (migración `20260521170000`) con `RAISE(ABORT,
'PHONE_DUPLICATE_IN_COMMUNITY')`. Dos familiares registrados con el mismo número es el caso típico.
Si el camino de alta no revisa el teléfono antes y no traduce el RAISE, el error escala crudo como
500 a mitad del lote, con las filas anteriores ya guardadas.

**Diagnóstico**, en prod:

```bash
grep -n "PHONE_DUPLICATE_IN_COMMUNITY" ~/.pm2/logs/emaus-api-error.log | tail
```

**Fix** (import, 2026-10-22, `specs/community-import-hardening/`): `importFromRetreat` revisa con
`findPhoneCollision` antes de cada alta, atrapa el RAISE, y responde `{ imported, skipped }` sin
cortar el lote. El modal marca antes de importar a quien choca (`phoneConflictWith`). Un camino de
alta nuevo tiene que hacer lo mismo: comparar con `phoneKey` (la misma normalización del listado)
y traducir el RAISE a 409 o a `skipped`, nunca dejarlo pasar.

**Por qué los tests no lo veían**: la base de test se arma con `synchronize` y no tenía el trigger.
Desde este fix, `setupTestDatabase` lo instala para toda la suite (ver skill `sqlite-migrations`).

**Auditar el repo**:

```bash
# Altas de community_member: cada una debe revisar el teléfono o atrapar el RAISE
grep -n "memberRepo.save\|addMember(" apps/api/src/services/communityService.ts
```

**Casos**: 2026-10-22, Buen Despacho: Alberto Garay tenía el teléfono de Eduardo Garay, ya miembro.
El import dio 500 tras guardar 25 de los seleccionados.

---

## 39. Doble barra de scroll: un `<select>` oculto de reka-ui fuera de `<main>`

**Síntoma**: en una vista (sobre todo en celular) se ven **dos** barras de scroll verticales: la del
contenido y otra de la página entera, que sigue bajando después del final de la lista.

**Causa**: en `AppLayout.vue` el que hace scroll es `<main>` (`overflow-y-auto`), no la página. Cada
`Select` de `@repo/ui` (reka-ui) deja un `<select>` nativo oculto con `position: absolute` para los
formularios. Si ningún ancestro dentro de `<main>` está posicionado, ese `<select>` se ubica respecto
a `<body>`: `<main>` no lo recorta y estira el documento. Con un `Select` por fila o por tarjeta (el
estado del miembro en las tarjetas móviles de Miembros) el documento midió 3618 px en una pantalla de
844.

**Cómo medirlo** (en la consola o con Playwright):

```js
[innerHeight, document.documentElement.scrollHeight]          // documento más alto que la pantalla
[...document.querySelectorAll('select')].filter((s) => s.offsetParent === document.body).length
```

**Fix**: `relative` en el contenedor raíz de la vista (dentro de `<main>`). Con eso los `<select>`
ocultos se posicionan dentro y `<main>` los recorta. Verificar que `scrollHeight === innerHeight` en
390 px y en 1280 px.

**Caso**: 2026-10-22, `CommunityMembersView.vue` (spec `community-attendance-faces`). Las otras seis
vistas de comunidad no lo tenían: su `Select` vive en una barra `sticky` o en un contenedor
posicionado. Ese mismo día, en **todas** las páginas de escritorio: el selector de retiro de
`Sidebar.vue` quedaba debajo del pliegue del sidebar y el documento medía 1028 px en una ventana de
800. Fix: `relative` en el contenedor con `overflow-y-auto` del `<nav>`. La medición de arriba lo
encuentra igual: el `<select>` con `offsetParent === document.body` estaba en el `<aside>`.

## 40. Bucle infinito de recarga: RouterLink que resuelve ruta con `:id` sin params

**Síntoma**: una ruta se abre y la página se **recarga sola en bucle** (decenas de navegaciones por
segundo, mismo URL). En sesión con retiro ya seleccionado puede verse estable; en sesión fresca
(dev nuevo, storageState limpio, usuario que abre un link directo) entra en bucle.

**Causa** (cadena de dos piezas):

1. Un `<RouterLink>` del sidebar resuelve una ruta cuyo `path` lleva `:id` **sin el param**. Los
   items de menú construyen su `to` en `getRouteWithParams` (`Sidebar.vue`), que solo inyecta
   `params.id` para la lista fija `routesRequiringId`. Un item de menú nuevo con una ruta
   `retreats/:id/*` que **no** se agregue a esa lista lanza `Missing required param "id"` en el
   setup del RouterLink (`useLink` → `router.resolve`).
2. El `app.config.errorHandler` de `main.ts` recupera errores de *setup function* con
   `window.location.reload()` guardado por `window.__EMAUS_BOOT_RECOVERED` — flag **por documento**:
   cada recarga la resetea, el error vuelve a lanzarse y el ciclo es infinito.

**Cómo diagnosticarlo**: contar **cargas reales del documento**, no navegaciones de history:
`page.on('load')` (Playwright) o eventos `framenavigated` del mainFrame. Contar solo
`replaceState/pushState` no ve los bucles de recarga pura y da falsos estables. El error de consola
(`[Vue errorHandler] setup function`) nombra la ruta que falla en el stack de `router.resolve`.

**Fix**: agregar el `routeName` faltante a `routesRequiringId` (patrón existente). Caso:
2026-11-07, `letters` y `server-briefing` faltaban; commit `918b96c2`. Pre-existente en master
`2b170c84` — cualquier item de menú nuevo con ruta `retreats/:id/*` reproduce el bug si se olvida.

## 41. Quirks de happy-dom + DOMPurify en tests de sanitización

**Síntoma**: un test que pasa HTML peligroso por `DOMParser`/DOMPurify revienta con un error de
**eval** (`HTMLScriptElement.[connectToNode]`), o un atributo peligroso (`href="javascript:…"`,
`onclick`) **sobrevive al sanitize solo en vitest** mientras que el mismo input sanitizado a mano
(en Node) sale limpio.

**Causa** (dos, ambas del harness happy-dom, no de producción; vistas en la 14):

1. El `DOMParser` de happy-dom **evalúa** los `<script>` inline al parsear (los navegadores no):
   dispara cuando el script no tiene `type` o trae un MIME de JS. Con `type="application/json"`
   no evalúa, y DOMPurify igual elimina la etiqueta.
2. Tras un `<script>` eliminado por DOMPurify, los **atributos peligrosos de los nodos que siguen
   sobreviven** el sanitize (verificado con matriz piecewise: `anchor-only` sanitiza bien;
   `script-then-anchor` se lo salta). En navegador real no ocurre.

**Fix**: en payloads de test usar `type="application/json"` para el script, y **no mezclar**
`<script>` y atributos peligrosos en el mismo HTML — aserciones separadas. Caso: 2026-11-07,
`helpMarkdown.test.ts` (spec `help-inline-videos`, research.md sección de quirks).

**DOMPurify 3.5 lo empeora** (2026-12-14, subida de dependencias de la ronda 5 de seguridad): bajo
happy-dom (14 y 21) deja pasar `onerror` y se come etiquetas; en la 14, aunque no haya ningún `<script>` antes.
`sanitize('<p><strong>b</strong> <img src=x onerror=alert(1)></p>')` devuelve
`<strong>b</strong> <img src="x" onerror="alert" 1="">`; en jsdom 24 y en Chromium sale limpio, y
con DOMPurify 3.3 happy-dom no fallaba. Para confirmarlo en Chromium: `@playwright/test` de
`apps/web` cargando `node_modules/dompurify/dist/purify.min.js` en una página vacía. Las suites que afirman **qué se sanitiza** corren en jsdom con un comentario en la
primera línea del archivo, sin tocar la config global:

```ts
// @vitest-environment jsdom
```

Hoy son ocho (`useFlyerContent`, `usePrintableDocument`, `helpStore`, `helpMarkdown`, `sanitize`,
`RetreatFlyerView`, `ResponsabilityAttachmentsDialog` y `PriestLetterDialog`). Una suite nueva de sanitización
nace en jsdom; si una existente empieza a fallar tras subir DOMPurify, comprobar el mismo input
en jsdom antes de tocar el sanitizador.

---

## 42. Dos copias de prosemirror en el editor

**Síntoma**: tras subir `@tiptap/*`, pegar HTML en el editor de plantillas falla con
`Can not convert <> to a Fragment (looks like multiple versions of prosemirror-model were loaded)`.
Escribir y dar formato siguen funcionando, así que ni los tests ni un vistazo lo detectan.

**Causa**: tiptap fija rangos de `prosemirror-*` distintos de los que ya había en el lockfile, y pnpm
deja dos copias de `prosemirror-model` y `prosemirror-transform`. Un nodo creado por una copia no
es instancia de la clase de la otra.

**Fix**: un override por versión en el `package.json` raíz que lleve las viejas a la nueva
(`"prosemirror-model@<1.25.13": "^1.25.13"`, igual con `prosemirror-transform`), y comprobar que
queda una sola:

```bash
/usr/bin/grep -cE '^  /prosemirror-(model|transform)@' pnpm-lock.yaml   # 2 = una de cada
```

Un override con selector de versión puede reescribir rangos de peer ajenos: comparar los peers del
lockfile contra master antes de commitear. La prueba que lo detecta es manual: build de
producción con `vite preview`, abrir una plantilla HTML y **pegar** HTML. Caso: `f2fe139f`.

## 43. CSP sin 'unsafe-eval': vue-i18n y el service worker

**Síntoma**: con una `Content-Security-Policy` sin `'unsafe-eval'`, toda vista que traduce un texto
queda en blanco. En consola: `[Vue errorHandler] … EvalError: Evaluating a string as JavaScript
violates … script-src`. En Report-Only solo se ve como reportes `script-src blocked=eval` con
`source` en el chunk `vendor`, uno por carga, y parece una sonda inofensiva.

**Causa**: vue-i18n 9 compilaba cada mensaje con `new Function` salvo que el build definiera
`__INTLIFY_JIT_COMPILATION__: true`. Desde la 10 interpreta los mensajes y la bandera ya no existe;
lo fija `localeMessagesCompile.test.ts`, que traduce con `Function` y `eval` prohibidos. El
`safeMessageCompiler` de `apps/web/src/i18n.ts` no interviene: solo lo usa `createSafeI18n`, que
no es la instancia de la app.

**Lo que sí es una sonda** (dentro de `try/catch`, se degrada sola): `allowsEval` de zod 4 e
`isEvalSupported` de pdf.js. La de zod está apagada con `config({ jitless: true })` en
`apps/web/src/config/zod.ts`, que `main.ts` carga antes que cualquier módulo que construya un
esquema: corre una sola vez, así que configurarlo después no sirve. Lo esperado es cero reportes
`script-src blocked=eval` en todas las páginas; uno por carga significa que algo construyó un
esquema antes. zod va en su propio chunk (`vendor-zod`): dentro de `vendor-ai` arrastraría el SDK
de IA a las páginas públicas.

**Lo que un recorrido de vistas no ve**: `connect-src` también rige los `fetch()` de librerías.
html-to-image (exportar el volante) descarga con `fetch` las hojas `@import` de Google Fonts y sus
fuentes para incrustarlas; sin esos orígenes en `connect-src` la imagen sale con la fuente de
respaldo y sin error visible (2026-12-20). La prueba de `nginxCspEnforced.simple.test.ts` cruza
cada `@import url(https://…)` de `apps/web/src` contra la política.

**Cómo comprobarlo antes de forzar la política**: un reporte no dice si el `eval` bloqueado rompe
algo. Hay que servir el build de producción con la política **forzada** y abrirlo en un navegador:
el `dist` local tras `pnpm --filter web build` (mismos hashes que prod si el commit es el mismo),
servido con la cabecera que arma `nginx.conf` en `$csp_strict`, y un recorrido que escuche
`securitypolicyviolation` (trae archivo, línea y columna; el reporte al servidor no).

**El service worker guarda las cabeceras.** Las navegaciones se responden con el `index.html`
precacheado (workbox, `registerType: 'prompt'`), y con él viajan las cabeceras del día en que se
cacheó. Dos consecuencias:

- Un cliente ya instalado no recibe la política nueva de nginx hasta el siguiente deploy (que
  cambia la revisión del `index.html`). No es un fallo del cambio en nginx.
- En pruebas locales, el navegador sigue cargando el build anterior aunque se haya recompilado:
  antes de medir, desregistrar el service worker y vaciar `caches`.

**Orden en producción**: primero el deploy del build sin eval, después la cabecera en nginx. Al
revés, quien entra sin service worker recibe el bundle viejo con la política nueva y ve la página
en blanco. Guarda: `apps/api/src/tests/infrastructure/nginxCspEnforced.simple.test.ts`.

---

## 44. Dobles que Vitest 4 rechaza

**Síntoma** (Vitest 1 → 4 y happy-dom 14 → 21, 2026-12-26: 265 pruebas en rojo, ninguna por la app):

- `TypeError: () => ({ … }) is not a constructor` al montar una vista. A veces solo se ve la
  consecuencia: `Cannot read properties of null (reading '$')`.
- `vi.spyOn() can only spy on a function. Received undefined.`

**Causa y fix**:

- Lo que la app crea con `new` (`ResizeObserver`, `Workbook`, `jsPDF`) necesita un doble con
  `function`, no una flecha:

  ```ts
  Workbook: vi.fn(function () {
  	return { addWorksheet: vi.fn() };
  }),
  ```

- happy-dom no trae `alert`, `confirm`, `prompt` ni `print`. `src/test/setup.ts` los define como
  funciones que **lanzan** si nadie las sustituyó: la prueba hace `vi.spyOn(window, 'confirm')`.
- El tercer cambio es el de `restoreAllMocks()` (§35).

**`document is not defined` con todas las pruebas en verde** (`Vitest caught 1 unhandled error`, sale con
código 1, a ratos): un temporizador que dejó un componente se disparó cuando el entorno del archivo ya
no existía. `src/test/pendingTimers.ts` los cancela al terminar cada archivo; si vuelve a salir, mirar
que `setup.ts` siga llamándolo antes de alargar esperas en la prueba que nombra el error.

## 45. Esquemas de zod 4: defaults, ids y mensajes

zod 4 desde 2026-12-26 en todo el monorepo (antes, 3 en general y 4 solo en el MCP). Lo que cambia
en silencio, sin error de tipos:

- **`.default()` se aplica también dentro de `.partial()` y de `.optional()`.** Un esquema de
  edición hecho con `.partial()` devuelve los campos que nadie mandó: editar la nota de una tarea
  previa la regresaría a `pending` y a la posición 0, y editar el sitio web de una comunidad
  cambiaría su `status` (se vio al preparar la subida, no llegó a producción). Pasa en las rutas con `assignParsedBody`, que guardan lo que
  devuelve el esquema. Los esquemas de edición usan **`partialForUpdate()`**
  (`packages/types/src/partial.ts`). Lo vigila `updateSchemasKeepAbsentFields.simple.test.ts`,
  que recorre todos los esquemas exportados.
- **`z.uuid()` y `z.string().uuid()` exigen versión y variante.** Hay filas creadas por migraciones
  con `randomblob` que no las traen (plantillas, tallas, inventario) y cada edición daría 400.
  Para ids: **`z.guid()`**.
- **`.default({})` ya no llena los defaults internos** del objeto: `.prefault({})`.
- **`z.record(enum, …)` exige todas las claves**: `z.partialRecord`. `z.record` pide dos argumentos.
- **`.url()` recorta espacios** al validar: el `.refine` del protocolo va antes (`url.ts`).
- **Errores**: `error.issues` (ya no hay `error.errors`), `error:` en vez de `errorMap` y
  `required_error`, `Enum.enum.x` en vez de `Enum.Enum.x`. El issue no trae el valor recibido;
  `localizeRegistrationIssue(issue, t, data)` lo busca en los datos para distinguir «vacío» de
  «no está en la lista».
- **Una lista más larga que su `.max()` da un solo error**, sin revisar cada elemento. Es el
  arreglo de GHSA-mrhx-c7xc-m3w5.

Para comprobar un cambio de versión de zod no alcanza la suite: comparar los esquemas exportados de
las dos versiones con las mismas entradas, y las dos API con las mismas escrituras sobre copias de
la base, mirando las tablas al final.
