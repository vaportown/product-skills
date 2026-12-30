// The public name of each product's plugin, skill and MCP bundle, oldest first. New source
// bundles use the last name. Earlier names stay: people installed packages under them, and
// released files, listings and the bundle admitted before a rename keep them.
//
// The keys are the product ids from PRODUCTS. An id is the stored key in the portfolio, the
// admitted catalog, the publication ledger and the submission records. It never changes.
export const PACKAGE_NAMES = Object.freeze({ textmock: Object.freeze(['textmock']), yaptake: Object.freeze(['yaptake', 'vaporcut']) });
/** The id of the product that uses or used a package name, or null for any other name. */
export function packageProduct(name) { return Object.keys(PACKAGE_NAMES).find((id) => PACKAGE_NAMES[id].includes(name)) ?? null; }
/** The names a package had before this one. */
export function earlierNames(name) { const names = PACKAGE_NAMES[packageProduct(name)]; return names.slice(0, names.indexOf(name)); }
