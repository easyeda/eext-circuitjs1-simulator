import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || '../circuitjs1-easyeda/build/gwt/out/circuitjs1');
const mappings = fs.readFileSync(path.join(dir, 'compilation-mappings.txt'), 'utf8');
const file = mappings.match(/^([A-F0-9]+\.cache\.js)\r?\nuser\.agent safari/m)?.[1];
if (!file) throw Error('Run gradle compileGwt with the safari permutation enabled');
const bundle = fs
	.readFileSync(path.join(dir, file), 'utf8')
	.replace(/\r\n/g, '\n')
	.replace('var $wnd = $wnd || window.parent;', 'var $wnd = window;');
if (
	!bundle.startsWith('var $wnd = window;') ||
	!bundle.includes('doImportFromLCEDA') ||
	!bundle.includes('getXmlTag') ||
	!bundle.includes('showScope') ||
	!bundle.includes('drawSymbol') ||
	/<\/script>/i.test(bundle)
)
	throw Error('Expected a standalone GWT module with the scope and terminal APIs');
const html = fs.readFileSync('iframe/index.html', 'utf8').replace(/\r\n/g, '\n');
const start = html.indexOf('var $wnd = window;');
const end = html.indexOf('</script>', start);
if (start < 0 || end < start) throw Error('Missing GWT script');
fs.writeFileSync('iframe/index.html', html.slice(0, start) + bundle.trimEnd() + '\n\n\n' + html.slice(end));
