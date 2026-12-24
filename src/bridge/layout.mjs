const directions = [
	[1, 0],
	[0, 1],
	[-1, 0],
	[0, -1],
];
// CircuitJS stores label flags in both XML and text dumps. Reserve a high bit
// for power flags so named nets (including VBUS) need no inferred voltage.
export const POWER_FLAG = 256;
export function flagDirection(part, ground = false) {
	// EDA angles are counterclockwise on screen. Net ports start on the left.
	const base = ground ? 1 : part.type === 'netport' ? 2 : 3;
	let dir = (base - Math.round((part.rotation || 0) / 90) + 4) % 4;
	if (part.mirror && dir % 2 === 0) dir = 2 - dir;
	return dir;
}
export function directionOf([x, y, u, v]) {
	return Math.abs(u - x) > Math.abs(v - y) ? (u > x ? 0 : 2) : v > y ? 1 : 3;
}
export function tip([x, y], dir, len) {
	const [dx, dy] = directions[dir];
	return [x + dx * len, y + dy * len];
}

// Map a sheet axis monotonically. A label needs more room than an ordinary
// grid step. Expand just the intervals constrained by nearby pins and wires.
export function sheetAxis(pts, key, sign, spaces) {
	const values = [...new Set(pts.map((p) => p[key]))].sort((a, b) => sign * (a - b));
	const gaps = new Map();
	for (const [a, b, min] of spaces) {
		const [from, to] = sign * (b - a) > 0 ? [a, b] : [b, a];
		if (from === to) continue;
		if (!gaps.has(to)) gaps.set(to, []);
		gaps.get(to).push([from, min]);
	}
	const table = new Map();
	let prev = 96,
		last = values[0];
	for (const n of values) {
		if (n !== last) prev += Math.max(1, Math.round(sign * (n - last) * 1.6));
		last = n;
		for (const [from, min] of gaps.get(n) || []) prev = Math.max(prev, table.get(from) + min);
		table.set(n, prev);
	}
	return (p) => table.get(p[key]);
}

// A wire name can be attached to either end. Prefer an unoccupied end,
// then continue the wire outward. Never move an explicit flag's anchor.
export function wireEnds(edges, parts) {
	const used = new Set(parts.flatMap((c) => c.pins.map((p) => p.x + ',' + p.y)));
	const byPoint = new Map();
	for (const [p, q] of edges)
		for (const [a, b] of [
			[p, q],
			[q, p],
		]) {
			const key = a.x + ',' + a.y;
			if (!byPoint.has(key)) byPoint.set(key, []);
			byPoint.get(key).push(b);
		}
	return (p, q) => {
		const cost = (a) => Number(used.has(a.x + ',' + a.y)) * 4 + (byPoint.get(a.x + ',' + a.y)?.length || 0);
		return q && cost(q) < cost(p) ? [q, p] : [p, q];
	};
}

const overlaps = ([l, t, r, b], [x, y, u, v]) => l <= u && x <= r && y <= b && t <= v;
const bounds = ([x, y], [u, v], pad) => [
	Math.min(x, u) - pad,
	Math.min(y, v) - pad,
	Math.max(x, u) + pad,
	Math.max(y, v) + pad,
];
const halfWidth = (text) => Math.ceil([...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 13 : 9), 0) / 2) + 2;
export function placeLabels(items, labels) {
	const boxes = [];
	for (const { tag, x } of items) {
		const [a, b, c, d] = x;
		boxes.push(bounds([a, b], [c, d], tag === 'w' ? 2 : tag === 'g' ? 7 : 9));
		if (['r', 'c', 'l'].includes(tag)) {
			const u = (a + c) / 2,
				v = (b + d) / 2;
			boxes.push(a === c ? [u + 8, v - 10, u + 48, v + 10] : [u - 23, v - 25, u + 23, v - 7]);
		}
	}
	// Place fixed-direction flags before free wire labels.
	labels.sort((a, b) => Number(b.fixed) - Number(a.fixed));
	for (const { pos, net, dir, fixed, power } of labels) {
		const w = halfWidth(net);
		let best;
		for (const d of fixed ? [dir] : new Set([dir, 0, 2, 3, 1])) {
			for (const len of [32, 40, 48, 64, 80]) {
				// LabeledNodeElm draws a lead ending 17 px before point2.
				const [x, y] = tip(pos, d, len - 17 + (d % 2 ? 12 : 4 + w));
				const text = [x - w, y - 9, x + w, y + 9];
				const lead = bounds(tip(pos, d, 12), tip(pos, d, len - 17), 1);
				const hits = boxes.reduce(
					(sum, b) => sum + Number(overlaps(text, b)) * 1000 + Number(overlaps(lead, b)) * 150,
					0,
				);
				const cost = hits + (d === dir ? 0 : 34) + len;
				if (!best || cost < best.cost) best = { cost, text, lead, end: tip(pos, d, len) };
			}
		}
		boxes.push(best.text, best.lead);
		items.push({ tag: 'ln', x: [...pos, ...best.end], attrs: power ? { te: net, f: POWER_FLAG } : { te: net } });
	}
}
