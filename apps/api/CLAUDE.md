# apps/api — reglas del build

## Dependencias nuevas → externalizar en `rollupOptions.external`

El `apps/api` se empaqueta como **bundle SSR** con Vite/Rollup. **Toda dependencia de Node que
agregues** (`pnpm --filter api add <dep>`) **debe añadirse a `rollupOptions.external` en
`apps/api/vite.config.ts`**, junto a `typeorm`/`express`/etc. Si no, `pnpm build` falla con
*"Rollup failed to resolve import «dep»"*.

**Ni los tests, ni el lint, ni `tsc`/`vue-tsc` detectan esto — solo `pnpm build`.** Regla: tras
agregar una dep al api, externalizarla y correr `pnpm build` antes de dar por terminado.

## El bundle tiene que llamarse `dist/index.js`

Producción arranca ese archivo. `vite-plugin-node` se queda en la 3: la 7 emite `dist/index.cjs` y
`pnpm build` termina bien igual (visto el 2026-12-26). Tras tocar `vite` o ese plugin, mirar
`ls apps/api/dist`.

`vite-node` también llega a producción: el deploy corre con él `migration:run`.

> La prohibición de `__dirname`/`require` en este bundle (ESM: crashea el API al arrancar en prod)
> vive en el `CLAUDE.md` de la raíz, siempre cargado.
