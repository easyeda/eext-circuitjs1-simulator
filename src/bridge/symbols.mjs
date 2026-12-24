const labels = {
	a: ['IN-', 'IN+', 'OUT'],
	f: ['G', 'S', 'D', 'B'],
	j: ['G', 'S', 'D'],
	t: ['B', 'C', 'E'],
	dar: ['B', 'C', 'E'],
	pt: ['A', 'B', 'W'],
	S: ['COM', 'A', 'B'],
	p: ['+', '-'],
	pc: ['+', '-'],
	as: ['A', 'B', 'CTL'],
	as2: ['COM', 'A', 'B', 'CTL'],
	T: ['P1', 'S1', 'P2', 'S2'],
	I: ['IN', 'OUT'],
	SCR: ['A', 'K', 'G'],
	Triac: ['T2', 'T1', 'G'],
	v: ['-', '+'],
	i: ['-', '+'],
	r: ['1', '2'],
	l: ['1', '2'],
	c: ['1', '2'],
	d: ['A', 'K'],
	LED: ['A', 'K'],
	z: ['A', 'K'],
};
function pinName(i, n) {
	const post = i.posts?.[n];
	if (post?.name) return post.name;
	if (['And', 'Or', 'Xor', 'Nand', 'Nor'].includes(i.tag)) return n === i.posts.length - 1 ? 'Y' : 'I' + (n + 1);
	if ((i.tag === 'f' || i.tag === 'j') && i.attrs.f & 1) return ['G', 'D', 'S', 'B'][n];
	return labels[i.tag]?.[n] || String(n + 1);
}
const display = {
	a: 'OPAMP',
	S: 'SPDT',
	I: 'NOT',
	L: 'IN',
	M: 'OUT',
	O: 'OUT',
	f: 'MOS',
	j: 'JFET',
	pt: 'POT',
	pc: 'CAP+',
	cc: 'SUB',
	cl: 'LOGIC',
	R: 'RAIL',
	p: 'PROBE',
	as: 'SW',
	as2: 'SPDT',
	tt: 'XFMR',
	T: 'XFMR',
	v: 'VS',
	i: 'IS',
};
export function titleOf(i) {
	if (i.tag === 'f') return (i.attrs.f & 1 ? 'P' : 'N') + 'MOS';
	if (['cc', 'cl'].includes(i.tag) && i.attrs.mo) return i.attrs.mo;
	return display[i.tag] || i.type || i.tag;
}

// Native 3.0 symbol coordinates use a downward Y axis before EDA converts
// the document. Map strokes and electrical terminals with the same scale.
const cache = new Map();
function source(uuid, name, pins, drawing, scale, net) {
	const rows = [];
	const partId = '1000000000000000';
	function row(type, body, id) {
		rows.push(JSON.stringify({ type, ticket: rows.length, id }) + '||' + JSON.stringify(body) + '|');
	}
	row('DOCHEAD', { docType: 'SYMBOL', uuid, version: '1', updateTime: Date.now() });
	row('PART', { title: name + '.1' }, partId);
	const unit = (n) => +(n * scale).toFixed(5);
	function graphic(type, data) {
		row(type, { partId, zIndex: rows.length, locked: false, ...data }, String(4000000000000000 + rows.length));
	}
	function attr(parentId, key, value, x = 0, y = 0) {
		graphic('ATTR', {
			parentId,
			key,
			value,
			keyVisible: false,
			valueVisible: false,
			x,
			y,
			rotation: 0,
			align: 'LEFT_MIDDLE',
			fontSize: 5,
		});
	}
	if (net) attr(partId, 'Global Net Name', net);
	else attr(partId, 'Designator', 'U?');
	attr(partId, 'Name', net || name);
	// Render the actual vectors. The original drawing already includes leads,
	// lettering and values. Do not add a rectangular body or extra pin labels.
	for (const r of drawing) {
		if (r.text != null) {
			graphic('TEXT', {
				value: r.text,
				color: r.color,
				x: unit(r.pos[0]),
				y: unit(r.pos[1]),
				fontSize: unit(r.size),
				rotation: r.rotation,
				align: r.align,
				fontFamily: 'Arial',
				fontWeight: r.bold,
			});
		} else {
			// The EDA renderer requires an explicit closing segment even when closed is true.
			const path =
				r.closed && String(r.points[0]) !== String(r.points.at(-1)) ? [...r.points, r.points[0]] : r.points;
			graphic('POLY', {
				points: path.map(([x, y]) => ({ x: unit(x), y: unit(y) })),
				closed: r.closed,
				strokeWidth: unit(r.width),
				strokeColor: r.color,
				fillColor: r.fill ? r.color : null,
			});
		}
	}
	for (const [n, { x, y, label }] of pins.entries()) {
		const id = String(2000000000000000 + n);
		row('PIN', { partId, display: true, x, y, length: 0, rotation: 0, pinShape: 'NONE', zIndex: rows.length }, id);
		attr(id, 'Pin Number', String(n + 1), x, y);
		attr(id, 'Pin Name', label, x, y);
		attr(id, 'Pin Type', net ? 'IN' : 'Passive', x, y);
	}
	return rows.join('\n');
}

let library;
const symbols = new Map();
async function getLibrary(api) {
	if (!library) {
		const symbol = {
			getClassificationTree: async () => [],
			getSupportedSymbolTypes: async () => [2, 18, 19],
			getDetail: async (uuid) => symbols.get(uuid),
			getList: async ({ page = 1, pageSize = 20 } = {}) => {
				const items = [...symbols.values()];
				return {
					count: items.length,
					lists: items.slice((page - 1) * pageSize, page * pageSize),
					page,
					pageSize,
					totalPage: Math.ceil(items.length / pageSize),
				};
			},
		};
		library = await api.lib_LibrariesList.registerExtendLibrary('CircuitJS1-Symbols', { symbol });
		if (!library) throw Error('无法注册 CircuitJS1 内置符号库');
	}
	return library;
}
export async function symbolRef(api, i, targets, scale = 0.625, net, symbolType = 2) {
	if (!i.drawing?.length) throw Error('缺少 CircuitJS 符号图形 ' + i.tag);
	const [x, y] = targets[0];
	const pins = targets.map(([u, v], n) => ({ x: +(u - x).toFixed(8), y: +(y - v).toFixed(8), label: pinName(i, n) }));
	const name = titleOf(i)
		.replace(/[^a-zA-Z0-9_+.-]/g, '_')
		.slice(0, 42);
	const key = JSON.stringify([name, pins, i.drawing, scale, net, symbolType]);
	const libraryUuid = await getLibrary(api);
	if (!cache.has(key)) {
		// Distinct project identities for variants with different pin geometry.
		const uuid = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
			b.toString(16).padStart(2, '0'),
		).join('');
		symbols.set(uuid, {
			name,
			title: name,
			uuid,
			symbolType,
			data: source(uuid, name, pins, i.drawing, scale, net),
			version: '1',
			classification: [],
		});
		cache.set(key, uuid);
	}
	return { uuid: cache.get(key), libraryUuid, libraryType: '2' };
}
