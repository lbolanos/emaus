/**
 * sanitize-html depends on ESM-only packages. Node loads them with require(); jest's module
 * registry refuses to. This hands the tests the real library through Node's own loader, which
 * is how the API loads it (see moduleNameMapper in jest.config.json).
 */
const { createRequire } = process.getBuiltinModule('module');

module.exports = createRequire(__filename)('sanitize-html');
