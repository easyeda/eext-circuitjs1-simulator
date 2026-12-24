// CircuitJS has integer screen coordinates. EDA pins may lie on a fractional grid.
// Keep all terminal coordinates intact. Only newly generated bends can move.
const equal = (p, q) => p[0] === q[0] && p[1] === q[1];
const straight = (p, q) => p[0] === q[0] || p[1] === q[1];
const length = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]);
const between = (x, a, b) => x >= Math.min(a, b) && x <= Math.max(a, b);
const onLine = (p, a, b) => between(p[0], a[0], b[0]) && between(p[1], a[1], b[1]);
const key = (p) => p.join(',');

// At a crossing EDA makes a junction if *either* line ends there. An interior
// crossing is safe. Never put a bend on an existing line or pass over a pin.
function clear(a, b, points) {
	return !points.some((p) => onLine(p, a, b) && !equal(p, a) && !equal(p, b));
}

function* candidates(a, b, verticalFirst) {
	const [x, y] = a,
		[u, v] = b;
	if (!straight(a, b)) {
		const corners = [
			[u, y],
			[x, v],
		];
		if (verticalFirst) corners.reverse();
		for (const corner of corners) yield [a, corner, b];
	}
	// Try a centred dogleg, then alternate tracks on either side of the endpoints.
	for (const d of [0, 5, 10, 20, 40, 2, 1, 0.5]) {
		const xs = d ? [Math.min(x, u) - d, Math.max(x, u) + d] : [(x + u) / 2];
		const ys = d ? [Math.min(y, v) - d, Math.max(y, v) + d] : [(y + v) / 2];
		if (y !== v) for (const mid of xs) if (mid !== x && mid !== u) yield [a, [mid, y], [mid, v], b];
		if (x !== u) for (const mid of ys) if (mid !== y && mid !== v) yield [a, [x, mid], [u, mid], b];
	}
	// A crowded terminal may only have one free exit. Allow independent
	// directions at the two ends when neither simple dogleg is available.
	for (const distance of [5, 10, 2, 1, 0.5, 0.25, 0.125]) {
		for (const dx of [distance, -distance])
			for (const dy of [distance, -distance]) {
				if (x + dx !== u && v + dy !== y) yield [a, [x + dx, y], [x + dx, v + dy], [u, v + dy], b];
				if (y + dy !== v && u + dx !== x) yield [a, [x, y + dy], [u + dx, y + dy], [u + dx, v], b];
			}
	}
}

function choose(link, points, lines) {
	const { a, b, verticalFirst } = link;
	if (straight(a, b) && clear(a, b, points)) return [a, b];
	for (const path of candidates(a, b, verticalFirst)) {
		const bends = path.slice(1, -1);
		if (bends.some((p) => points.some((q) => equal(q, p)) || lines.some(([s, t]) => onLine(p, s, t)))) continue;
		if (path.slice(1).every((p, i) => clear(path[i], p, points))) return path;
	}
}

// Reserve even the zero-length leads: those pins already sit on their target.
export async function routeWires(links, report = () => {}) {
	const contacts = new Map();
	const unique = new Map();
	for (const { a, b, verticalFirst } of links) {
		contacts.set(key(a), a);
		contacts.set(key(b), b);
		if (equal(a, b)) continue;
		const id = [key(a), key(b)].sort().join('|');
		if (!unique.has(id)) unique.set(id, { a, b, verticalFirst });
	}
	const points = [...contacts.values()];
	const pending = [...unique.values()];
	// Keep existing axial runs in place before picking elbows for skew runs.
	pending.sort(
		(l, r) => Number(straight(r.a, r.b)) - Number(straight(l.a, l.b)) || length(l.a, l.b) - length(r.a, r.b),
	);
	const lines = [];
	let adjusted = 0;
	await report('route', 0, pending.length);
	for (const [index, link] of pending.entries()) {
		let path = choose(link, points, lines);
		// A four-way junction can have every exit occupied. Branch from a
		// connected segment rather than drawing a fifth line over the others.
		if (!path) {
			for (const [a, b] of [
				[link.a, link.b],
				[link.b, link.a],
			]) {
				for (const [s, t] of lines) {
					if (!equal(s, a) && !equal(t, a)) continue;
					const mid = [(s[0] + t[0]) / 2, (s[1] + t[1]) / 2];
					if (lines.some(([c, d]) => (c !== s || d !== t) && onLine(mid, c, d))) continue;
					path = choose({ a: mid, b }, points, lines);
					if (path) {
						// Make the branch an explicit T in the editor and in the exported graph.
						const branch = lines.findIndex(([u, v]) => u === s && v === t);
						lines.splice(branch, 1, [s, mid], [mid, t]);
						points.push(mid);
						break;
					}
				}
				if (path) break;
			}
		}
		if (!path) throw Error('无法安全连接 ' + key(link.a) + ' 与 ' + key(link.b) + '，已阻止可能的误连');
		if (path.length > 2) adjusted++;
		points.push(...path.slice(1, -1));
		for (let n = 1; n < path.length; n++) lines.push([path[n - 1], path[n]]);
		if ((index + 1) % 16 === 0 || index + 1 === pending.length) await report('route', index + 1, pending.length);
	}
	return { lines: lines.map(([a, b]) => [...a, ...b]), adjusted };
}
