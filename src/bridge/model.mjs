import { description, recognize, placeModel } from './recognize.mjs';
import { directionOf, flagDirection, placeLabels, sheetAxis, tip, wireEnds } from './layout.mjs';
// CircuitJS XML attributes, not positions in the legacy text dump.
export const parts = {
	r: ['R', 'r', 'Value', 'Ω'],
	c: ['C', 'c', 'Value', 'F'],
	l: ['L', 'l', 'Value', 'H'],
	v: ['V', 'maxv', 'Voltage[V]', 'V'],
	ac: ['V', 'maxv', 'Voltage[V]', 'V'],
	clock: ['V', 'maxv', 'Voltage[V]', 'V'],
	R: ['V', 'maxv', 'Voltage[V]', 'V'],
	i: ['I', 'cu', 'Current[A]', 'A'],
	s: ['SW'],
	d: ['D'],
	z: ['ZD'],
	LED: ['LED'],
	t: ['Q'],
	pnp: ['Q'],
};

const factors = { p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, '': 1, R: 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };
export function numberOf(raw, unit = '') {
	const s = String(raw ?? '')
		.trim()
		.replace(/\s+/g, '')
		.replace(/[µμ]/g, 'u')
		.replace(/meg/i, 'M')
		.replace(/ohms?|Ω/gi, 'Ω')
		.replace(/^([+-]?\d+)([RkKMGmunp])(\d+)(?=[ΩFHA]?$)/, '$1.$3$2');
	const m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([pnumRkKMG]?)(Ω|F|H|A|V|Hz|%|°)?$/i);
	if (!m || (m[3] && unit && m[3].toUpperCase() !== unit.toUpperCase())) return NaN;
	return Number((Number(m[1]) * factors[m[2]]).toPrecision(14));
}
function format(n, unit) {
	const prefix = ['G', 'M', 'k', '', 'm', 'u', 'n', 'p'].find((k) => Math.abs(n) >= factors[k]) || '';
	return String(Number((n / factors[prefix]).toPrecision(14))) + prefix + unit;
}

export function kindOf({ tag, attrs }) {
	if (tag === 'v' && +attrs.wf === 1) return 'ac';
	if (tag === 'v' && +attrs.wf === 2) return 'clock';
	if (tag === 't' && +attrs.pn === -1) return 'pnp';
	return tag;
}

export function validate(items) {
	if (!items.length) throw Error('没有可转换的电路。');
	const errors = new Set();
	for (const item of items) {
		const { tag, x, attrs } = item;
		if (
			item.custom &&
			item.posts?.length &&
			x.length === 4 &&
			x.every(Number.isSafeInteger) &&
			item.posts.every((p) => Number.isSafeInteger(p.x) && Number.isSafeInteger(p.y))
		)
			continue;
		const kind = kindOf(item);
		if (!['g', 'ln', 'w'].includes(tag) && (!Object.hasOwn(parts, tag) || ['ac', 'clock', 'pnp'].includes(tag))) {
			errors.add('不支持 ' + tag);
			continue;
		}
		if (x.length !== 4 || !x.every(Number.isSafeInteger) || (x[0] === x[2] && x[1] === x[3]))
			errors.add(tag + ' 坐标无效');
		if (tag === 't' && x[0] !== x[2] && x[1] !== x[3]) errors.add('请将三极管水平或垂直放置');
		if (tag === 'ln' && !attrs.te) errors.add('缺少网络名称');
		if (['R', 'v'].includes(tag) && !(tag === 'R' ? [0] : [0, 1, 2]).includes(+(attrs.wf || 0)))
			errors.add(tag + ' 暂不支持波形 ' + attrs.wf);
		const key = parts[kind]?.[1];
		if (key && (!Number.isFinite(+attrs[key]) || (['r', 'c', 'l'].includes(tag) && !(+attrs[key] > 0))))
			errors.add(tag + ' 参数无效');
		if (['ac', 'clock'].includes(kind) && !(+attrs.fr > 0)) errors.add('频率无效');
	}
	if (errors.size) throw Error([...errors].join('、') + '。没有写入原理图。');
}

export function properties(item) {
	const kind = kindOf(item),
		a = item.attrs;
	const [, key, field, unit] = parts[kind];
	const p = { CircuitJS: kind };
	if (key) p[field] = format(+a[key] + (['R', 'v'].includes(kind) ? +(a.bias || 0) : 0), unit);
	if (kind === 's') p['开关状态'] = +a.p === 0 ? '闭合' : '断开';
	if (['ac', 'clock'].includes(kind)) {
		p['Frequency[Hz]'] = String(+a.fr);
		p['Voltage Offset[V]'] = String(+(a.bias || 0));
		p['Phase[deg]'] = String((+(a.phaseShift || 0) * 180) / Math.PI);
		if (kind === 'clock') p['Duty Cycle[%]'] = String(100 * +(a.dutyCycle ?? 0.5));
	}
	// Keep model settings that don't have a native property. Never replay old coordinates or values.
	const settings = {};
	for (const k of ['iv', 'sr', 'ic', 'isat', 'mo', 'be', 'mm', 'cr', 'cg', 'cb', 'mbc', 'riseTime']) {
		if (a[k] != null) settings[k] = a[k];
	}
	if (Object.keys(settings).length) p.CircuitJSSettings = JSON.stringify(settings);
	return p;
}

function identify(part) {
	const p = part.props;
	if (p.CircuitJSModel) return undefined;
	if (Object.hasOwn(parts, p.CircuitJS)) return p.CircuitJS;
	const name = description(part);
	if (part.pins.length === 2) {
		if (/^(?:电阻|resistor|res)$/i.test(part.name) || p['阻值'] != null || p.Resistance != null) return 'r';
		if (/^(?:电容|capacitor|cap)$/i.test(part.name) || p['容值'] != null || p.Capacitance != null) return 'c';
		if (/^(?:电感|inductor)$/i.test(part.name) || p['电感值'] != null || p.Inductance != null) return 'l';
	}
	if (/电阻|\b(?:RESISTOR|RES)\b/i.test(name) && part.pins.length === 2) return 'r';
	if (/电容|\b(?:CAPACITOR|CAP)\b/i.test(name) && part.pins.length === 2) return 'c';
	if (/电感|\bINDUCTOR\b/i.test(name) && part.pins.length === 2) return 'l';
	if (/Single DC|\bRail\b/i.test(name)) return 'R';
	if (/Voltage Source\(AC\)/i.test(name)) return 'ac';
	if (/Voltage Source\(Clock\)/i.test(name)) return 'clock';
	if (/\bPNP\b/i.test(name)) return 'pnp';
	if (/\bNPN\b/i.test(name)) return 't';
	if (/Zener|稳压管/i.test(name)) return 'z';
	if (/发光二极管|\bLED\b/i.test(name + ' ' + (p['LCSC Part Name'] || ''))) return 'LED';
	if (/二极管|\bDIODE\b|\b1N(?:4148|400[1-7])\w*\b/i.test(name)) return 'd';
	const prefix = part.ref.match(/^[A-Z]+/i)?.[0].toUpperCase();
	return new Map([
		['R', 'r'],
		['C', 'c'],
		['L', 'l'],
		['D', 'd'],
		['ZD', 'z'],
		['LED', 'LED'],
		['SW', 's'],
		['SWITCH', 's'],
		['V', 'v'],
		['BT', 'v'],
		['I', 'i'],
	]).get(prefix);
}

// The first CircuitJS voltage-source post is negative. For diodes it is the anode.
export function orderedPins(kind, pins) {
	const sorted = [...pins].sort((a, b) => +a.num - +b.num);
	if (['t', 'pnp'].includes(kind)) {
		const named = ['B', 'C', 'E'].map((n) => sorted.find((p) => p.name.toUpperCase() === n));
		if (named.every(Boolean)) return named;
		return [sorted[1], sorted[0], sorted[2]];
	}
	const first = {
		v: /^(-|−|NEG)$/,
		ac: /^-$/,
		clock: /^-$/,
		i: /^-$/,
		d: /^(A|ANODE|\+)$/i,
		z: /^(A|ANODE|\+)$/i,
		LED: /^(A|ANODE|\+)$/i,
	}[kind];
	if (first && (first.test(sorted[1].name) || (!first.test(sorted[0].name) && ['v', 'LED'].includes(kind))))
		sorted.reverse();
	return sorted;
}

export function attributes(part, kind) {
	const p = part.props,
		a = {};
	if (p.CircuitJSSettings) {
		const saved = JSON.parse(p.CircuitJSSettings);
		for (const k of ['iv', 'sr', 'ic', 'isat', 'mo', 'be', 'mm', 'cr', 'cg', 'cb', 'mbc', 'riseTime']) {
			if (saved[k] != null) a[k] = String(saved[k]);
		}
	}
	// CircuitJS distinguishes reset values (iv/ic) from the initial
	// solver state (vd/i). Start at the specified initial conditions.
	if (kind === 'c' && a.iv != null && Number.isFinite(+a.iv)) a.vd = a.iv;
	if (kind === 'l' && a.ic != null && Number.isFinite(+a.ic)) a.i = a.ic;
	const [, key, field, unit] = parts[kind];
	if (key) {
		const raw = [
			p[field],
			p.Value,
			p[{ r: '阻值', c: '容值', l: '电感值' }[kind]],
			p[{ r: 'Resistance', c: 'Capacitance', l: 'Inductance' }[kind]],
			p['参数值'],
			part.name,
			part.device,
		].find((v) => v != null && String(v).trim() && !String(v).startsWith('={'));
		const value = numberOf(raw, unit);
		if (!Number.isFinite(value) || (['r', 'c', 'l'].includes(kind) && value <= 0))
			throw Error('无法解析参数 ' + (raw || '空'));
		a[key] = value;
	}
	if (kind === 's') a.p = /闭合|closed|^on$|^0$/i.test(p['开关状态'] || p.State) ? 0 : 1;
	if (kind === 't' || kind === 'pnp') a.pn = kind === 't' ? 1 : -1;
	if (['R', 'v', 'ac', 'clock'].includes(kind)) a.wf = kind === 'ac' ? 1 : kind === 'clock' ? 2 : 0;
	if (a.wf) {
		a.fr = numberOf(p['Frequency[Hz]'], 'Hz');
		a.bias = numberOf(p['Voltage Offset[V]'] || 0, 'V');
		a.phaseShift = (numberOf(p['Phase[deg]'] || 0) * Math.PI) / 180;
		if (a.wf === 2) a.dutyCycle = numberOf(p['Duty Cycle[%]'] ?? 50) / 100;
		if (!(a.fr > 0) || !Object.values(a).every((v) => Number.isFinite(+v))) throw Error('波形参数无效');
	}
	return a;
}

const pointKey = (p) => p.x + ',' + p.y;
export function transistorPosts(x, attrs) {
	const [a, b, c, d] = x,
		sign = (attrs.f & 1 ? -1 : 1) * (+attrs.pn || 1);
	const dx = b === d ? 0 : 16 * sign,
		dy = a === c ? 0 : -16 * sign;
	return [
		[a, b],
		[c + dx, d + dy],
		[c - dx, d - dy],
	];
}

// Split polylines at T junctions and pins. Crossings without a vertex stay separate.
export function* segmentBatches(lines, contacts) {
	const vertices = new Map(contacts.map((p) => [pointKey(p), p]));
	const edges = [];
	for (const line of lines) {
		let last;
		for (let i = 0; i < line.length; i += 2) {
			const p = { x: line[i], y: line[i + 1] };
			vertices.set(pointKey(p), p);
			if (last && pointKey(last) !== pointKey(p)) edges.push([last, p]);
			last = p;
		}
	}
	const result = new Map();
	const candidates = [...vertices.values()];
	let done = 0;
	for (const [a, b] of edges) {
		const dx = b.x - a.x,
			dy = b.y - a.y;
		const between = candidates.filter(
			(p) =>
				Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) < 1e-7 &&
				(p.x - a.x) * (p.x - b.x) <= 0 &&
				(p.y - a.y) * (p.y - b.y) <= 0,
		);
		between.sort((p, q) => (p.x - q.x) * dx + (p.y - q.y) * dy);
		for (let i = 1; i < between.length; i++) {
			const pair = between.slice(i - 1, i + 1);
			result.set(pair.map(pointKey).sort().join(':'), pair);
		}
		// Let the iframe repaint during large intersection scans.
		if (++done % 16 === 0 || done === edges.length) yield { done, total: edges.length };
	}
	return [...result.values()];
}

export function segments(lines, contacts) {
	const batches = segmentBatches(lines, contacts);
	let step = batches.next();
	while (!step.done) step = batches.next();
	return step.value;
}

export function convert({ components, wires }, preparedEdges) {
	const items = [],
		warnings = [],
		contacts = components.flatMap((c) => c.pins);
	const edges =
		preparedEdges ??
		segments(
			wires.flatMap((w) => w.lines),
			contacts,
		);
	const pts = [...contacts, ...edges.flat()];
	if (!pts.length) throw Error('当前原理图没有可读取的电路。');
	const ends = wireEnds(edges, components);
	const named = [];
	for (const wire of wires) {
		if (!wire.net || /^\$/.test(wire.net)) continue;
		for (const [x, y, u, v] of wire.lines) {
			const [pin, other] = ends({ x, y }, u == null ? null : { x: u, y: v });
			named.push({ net: wire.net, pin, other });
		}
	}
	const gapX = [],
		gapY = [];
	const flags = new Set(components.filter((p) => ['netflag', 'netport'].includes(p.type)).map((p) => p.net));
	for (const { pin, other, net } of named) {
		if (!other || flags.has(net) || (pin.x === other.x && pin.y === other.y)) continue;
		const dx = Math.sign(pin.x - other.x),
			dy = Math.sign(pin.y - other.y);
		for (const p of pts) {
			const x = p.x - pin.x,
				y = p.y - pin.y;
			if (Math.abs(x) <= 8 && Math.abs(y) <= 12 && y !== 0) gapY.push([pin.y, p.y, 22]);
			if (dx && Math.abs(x) < 30 && Math.abs(y) <= 12 && y !== 0 && dx * x > 0) gapY.push([pin.y, p.y, 30]);
			if (dx && dx * x > 0 && dx * x < 55 && Math.abs(y) <= 12) gapX.push([pin.x, p.x, 36 + 9 * net.length]);
			if (dy && dy * y > 0 && dy * y < 25 && Math.abs(x) < 15) gapY.push([pin.y, p.y, 44]);
		}
	}
	const X = sheetAxis(pts, 'x', 1, gapX),
		Y = sheetAxis(pts, 'y', -1, gapY);
	const xy = (p) => [X(p), Y(p)];
	const add = (tag, a, b, attrs = {}) => items.push({ tag, x: [...a, ...b], attrs });
	function connect(a, b) {
		if (a[0] !== b[0] || a[1] !== b[1]) add('w', a, b);
	}
	// A named net may span several physically disconnected wire groups.
	const parents = new Map();
	function root(p) {
		let k = pointKey(p);
		while (parents.has(k)) k = parents.get(k);
		return k;
	}
	for (const [p, q] of edges) {
		connect(xy(p), xy(q));
		const a = root(p),
			b = root(q);
		if (a !== b) parents.set(a, b);
	}
	const labels = new Set(),
		grounds = new Set(),
		supplies = new Set();
	// A round trip can bring back both a power flag and its physical DC
	// source. Do not create a second ideal source on the same named net.
	const driven = new Set(
		components
			.filter((c) => c.type === 'part' && c.pins.length === 1 && identify(c) === 'R')
			.map((c) => root(c.pins[0])),
	);
	for (const part of components)
		if (part.type === 'netflag' && driven.has(root(part.pins[0]))) supplies.add(part.net);
	for (const { net, pin } of named) if (driven.has(root(pin))) supplies.add(net);
	const pending = [];
	const used = new Set(pts.map((p) => String(xy(p))));
	function label(net, pin, part, other) {
		const flag = part?.type === 'netflag';
		if (!net || /^\$/.test(net)) return;
		const id = root(pin),
			pos = xy(pin);
		if (/^(GND|0)$/i.test(net)) {
			if (!grounds.has(id)) add('g', pos, tip(pos, part ? flagDirection(part, true) : 1, 32));
			grounds.add(id);
			return;
		}
		if (/[&"<>]/.test(net)) throw Error('网络名含 CircuitJS 无法回存的字符，请重命名：' + net);
		if (!labels.has(id + '|' + net)) {
			const dir = part ? flagDirection(part) : other ? directionOf([...xy(other), ...pos]) : 0;
			pending.push({ net, pos, dir, fixed: !!part, power: flag });
			labels.add(id + '|' + net);
		}
		if (flag && !supplies.has(net)) {
			if (part.props?.CircuitJSRail) {
				try {
					const [original, dx, dy, attrs] = JSON.parse(part.props.CircuitJSRail);
					if (
						original === net &&
						Number.isSafeInteger(dx) &&
						Number.isSafeInteger(dy) &&
						+attrs.wf > 0 &&
						Number.isFinite(+attrs.maxv)
					) {
						// The waveform supplies its own symbol. Keep the net label only on
						// other, disconnected wire groups that reference the same net.
						const duplicate = pending.findIndex((l) => l.net === net && String(l.pos) === String(pos));
						if (duplicate >= 0) pending.splice(duplicate, 1);
						items.push({
							tag: 'R',
							x: [...pos, pos[0] + dx, pos[1] + dy],
							attrs,
							custom: true,
							posts: [{ x: pos[0], y: pos[1] }],
						});
						supplies.add(net);
						return;
					}
				} catch {
					warnings.push(net + ' 电源参数无法读取，请检查激励');
				}
			}
			const v = net.match(/^([+-]?\d+)(?:[vV.](\d+))?[vV]?(?:_P\d+)?$/);
			if (v && /v/i.test(net)) {
				add('R', pos, tip(pos, (flagDirection(part) + 1) % 4, 48), {
					wf: 0,
					maxv: Number(v[1] + '.' + (v[2] || '0')),
				});
				supplies.add(net);
			} else if (/^(VCC|VDD|VSS|VIN|AVDD|VBAT)$/i.test(net)) {
				warnings.push(net + ' 仅作网络标签，请按实际电压添加激励');
				supplies.add(net);
			}
		}
	}
	for (const part of components) {
		const { pins, type } = part;
		if (type === 'netflag' || type === 'netport') {
			label(part.net, pins[0], part);
			continue;
		}
		try {
			const model = recognize(part, xy);
			if (model) {
				items.push(placeModel(model, xy, used, connect));
				continue;
			}
			const kind = identify(part);
			if (!kind) throw Error('未支持的器件');
			const count = kind === 'R' ? 1 : ['pnp', 't'].includes(kind) ? 3 : 2;
			if (pins.length !== count) throw Error('引脚数量不匹配');
			const a = attributes(part, kind);
			if (
				['d', 'z', 'LED'].includes(kind) &&
				!part.props.CircuitJS &&
				!/^(二极管_Diode|稳压管_Zener)/.test(part.device) &&
				!pins.some((p) => /^(A|ANODE|\+)$/i.test(p.name))
			) {
				throw Error('无法确定阳极，请核对引脚名');
			}
			if (
				count === 3 &&
				!part.props.CircuitJS &&
				!/通用三极管/.test(part.device) &&
				!['B', 'C', 'E'].every((n) => pins.some((p) => p.name.toUpperCase() === n))
			)
				throw Error('无法确定 B/C/E 引脚');
			const [p, q, r] = (
				part.props.CircuitJSPostOrder === '1'
					? [...pins].sort((a, b) => +a.num - +b.num)
					: orderedPins(kind, pins)
			).map(xy);
			if (count === 1) add('R', p, tip(p, flagDirection({ ...part, type: 'netport' }), 48), a);
			else if (count === 3) {
				const end = [Math.round((q[0] + r[0]) / 2), Math.round((q[1] + r[1]) / 2)];
				if ((p[0] === end[0]) === (p[1] === end[1])) throw Error('三极管引脚布局不匹配');
				const x = [...p, ...end];
				const [, c] = transistorPosts(x, a);
				if ((q[0] - r[0]) * (c[0] - end[0]) + (q[1] - r[1]) * (c[1] - end[1]) < 0) a.f = 1;
				const [, collector, emitter] = transistorPosts(x, a);
				add('t', p, end, a);
				connect(q, collector);
				connect(r, emitter);
			} else add(['ac', 'clock'].includes(kind) ? 'v' : kind, p, q, a);
		} catch (e) {
			warnings.push((part.ref || part.device || type) + ' 已跳过，' + e.message);
		}
	}
	for (const { net, pin, other } of named) label(net, pin, null, other);
	placeLabels(items, pending);
	if (!items.some((i) => !['w', 'ln', 'g'].includes(i.tag)))
		throw Error('没有可仿真的器件。\n' + warnings.join('\n'));
	validate(items);
	return { items, warnings };
}

export function toXML(items) {
	validate(items);
	const escape = (v) =>
		String(v).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
	const body = items.map(({ tag, x, attrs }) => {
		if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(tag)) throw Error('图元标识无效');
		const values = Object.entries(attrs)
			.map(([k, v]) => {
				if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(k) || k === 'x') throw Error('无效属性');
				return ' ' + k + '="' + escape(v) + '"';
			})
			.join('');
		return '  <' + tag + ' x="' + x.join(' ') + '"' + values + '/>';
	});
	return ['<cir f="65" ts="0.000005" ic="10.2" vr="5">', ...body, '</cir>'].join('\n');
}
