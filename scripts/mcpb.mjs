import { readFileSync } from 'node:fs';
import { earlierNames, packageProduct } from './package-names.mjs';

// MCP Bundles (https://github.com/modelcontextprotocol/mcpb) for the products
// whose local MCP server is already installed on the user's computer. Each
// bundle holds only a launcher that verifies and starts that installed server.
export const MCPB_ROOT = 'mcpb';
export const MCPB_PRODUCTS = Object.freeze(['yaptake']);
export const MCPB_MANIFEST_VERSION = '0.3';
export const mcpbFile = (name, version) => `${name}-${version}.mcpb`;
export function mcpbPath(path) {
  const match = /^mcpb\/([a-z]+)\/(.+)$/.exec(path);
  return Boolean(match) && MCPB_PRODUCTS.includes(packageProduct(match[1])) && mcpbMembers(match[1]).includes(match[2]);
}
export function mcpbMembers(name) {
  if (packageProduct(name) === 'yaptake') return ['manifest.json', 'README.md', 'LICENSE', 'assets/icon.png', 'server/index.mjs', 'server/requirements.json'];
  throw new Error('Unknown MCP bundle product');
}
function yaptakeModule() { return readFileSync(new URL('./yaptake/mcp.mjs', import.meta.url), 'utf8'); }
export function yaptakeRequirements(manifest) {
  const r = manifest.runtime;
  if (packageProduct(manifest.product.id) !== 'yaptake' || r.install.type !== 'app' || !r.build) throw new Error('The released Mac editor is required');
  return { schemaVersion: 1, command: r.command, version: r.version, build: r.build, homepage: manifest.product.url };
}
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
function readme(manifest, setup) {
  const { name, url, agentGuideUrl } = manifest.product;
  return `# ${name} MCP bundle\n\n${manifest.product.description}\n\nThis bundle connects an MCP client, such as Claude Desktop, to the ${name} tools already on your computer. It contains a small launcher and no copy of ${name}.\n\n## Before you install\n\n${setup}\n\nSee the [setup guide](${agentGuideUrl}) for the supported connections and the first task.\n\n## License\n\nThe launcher in this bundle uses the MIT license. ${name} has its own terms at ${url}.\n`;
}
// Render the bundle's files. `links` are the product's public listing pages.
export function renderMcpb(manifest, { version, icon, license, links = {}, author, repository }) {
  const name = manifest.product.id;
  if (!MCPB_PRODUCTS.includes(packageProduct(name)) || !manifest.mcp) throw new Error('This product has no local MCP server');
  const product = manifest.product;
  const common = {
    manifest_version: MCPB_MANIFEST_VERSION, name, display_name: product.name, version, description: product.description,
    author, repository: { type: 'git', url: repository }, homepage: product.url, documentation: product.agentGuideUrl,
    ...(links.supportUrl ? { support: links.supportUrl } : {}), ...(icon ? { icon: 'assets/icon.png' } : {}),
  };
  const server = (env) => ({ type: 'node', entry_point: 'server/index.mjs', mcp_config: { command: 'node', args: ['${__dirname}/server/index.mjs'], ...(env ? { env } : {}) } });
  const policies = links.privacyPolicyUrl ? { privacy_policies: [links.privacyPolicyUrl] } : {};
  const p = manifest.runtime.platform;
  const files = {
    'manifest.json': json({
      ...common, server: server(null),
      compatibility: { platforms: ['darwin'], runtimes: { node: '>=20.0.0' } }, ...policies, keywords: ['video', 'editing', 'captions', 'transcript', 'mac'], license: 'MIT',
    }),
    'server/index.mjs': yaptakeModule(), 'server/requirements.json': json(yaptakeRequirements(manifest)),
    'README.md': readme(manifest, `Install [${product.name}](${product.url}) ${manifest.runtime.version} (build ${manifest.runtime.build}) or newer in Applications on a Mac with Apple silicon and macOS ${p.minimumVersion} or newer. Open a saved project in ${product.name} before you ask for an edit. The launcher checks the app's identity, version and developer signature before it starts the app's own MCP server.${earlierNames(name).map((earlier) => `\n\nThis bundle was named \`${earlier}\`. Remove that one from your client first, or the same tools appear twice.`).join('')}`),
    LICENSE: license,
  };
  if (icon) files['assets/icon.png'] = icon;
  return files;
}
