// Record one CircuitJS draw() call on a private canvas. Native transforms and
// text metrics are important for rotated coils, labels and optoelectronics.
let canvas;
export function symbolDrawing(sim, index, origin) {
	if (!sim.drawSymbol) throw Error('仿真器缺少符号绘制接口，请同步最新编译版本。');
	canvas ??= document.createElement('canvas');
	canvas.width = 1;
	const ctx = canvas.getContext('2d');
	ctx.font = '12px sans-serif';
	const records = [];
	const round = (n) => Math.round(n * 10000) / 10000;
	function point(x, y) {
		const m = ctx.getTransform();
		return [round(m.a * x + m.c * y + m.e - origin.x), round(m.b * x + m.d * y + m.f - origin.y)];
	}
	let paths = [],
		path;
	function moveTo(x, y) {
		path = [point(x, y)];
		paths.push(path);
	}
	function lineTo(x, y) {
		if (!path) return moveTo(x, y);
		const q = point(x, y),
			p = path.at(-1);
		if (q[0] !== p[0] || q[1] !== p[1]) path.push(q);
	}
	// Retain contrast of layered shapes such as motor rotors and LED displays.
	// CircuitJS normally draws white lettering on black; schematic paper is light.
	function ink(style) {
		if (typeof style !== 'string' || style === '#ffffff') return '#202020';
		return style;
	}
	function poly(points, closed, fill) {
		if (points.length < 2 || points.some((p) => !p.every(Number.isFinite))) return;
		records.push({
			points,
			closed,
			fill,
			color: ink(fill ? ctx.fillStyle : ctx.strokeStyle),
			width: fill ? 0.4 : ctx.lineWidth,
		});
	}
	function emit(fill) {
		for (const p of paths) poly(p.slice(), !!p.closed || fill, fill);
	}
	function rect(x, y, w, h) {
		moveTo(x, y);
		lineTo(x + w, y);
		lineTo(x + w, y + h);
		lineTo(x, y + h);
		path.closed = true;
	}
	function box(x, y, w, h, fill) {
		poly([point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)], true, fill);
	}
	function arc(cx, cy, r, start, end, ccw = false) {
		const tau = Math.PI * 2;
		let span = end - start;
		if (Math.abs(span) >= tau - 0.00001) span = ccw ? -tau : tau;
		else if (ccw && span > 0) span -= tau;
		else if (!ccw && span < 0) span += tau;
		const steps = Math.max(4, Math.ceil(Math.abs(span) * Math.sqrt(Math.max(r, 1)) * 1.8));
		for (let i = 0; i <= steps; i++) {
			const a = start + (span * i) / steps;
			lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
		}
	}
	function curve(...args) {
		if (!path) moveTo(args[0], args[1]);
		const control = [path.at(-1)];
		for (let j = 0; j < args.length; j += 2) control.push(point(args[j], args[j + 1]));
		for (let n = 1; n <= 24; n++) {
			const t = n / 24;
			let q = control;
			while (q.length > 1)
				q = q.slice(1).map(([x, y], i) => [(1 - t) * q[i][0] + t * x, (1 - t) * q[i][1] + t * y]);
			path.push(q[0].map(round));
		}
	}
	function text(value, x, y) {
		if (!String(value).trim()) return;
		const m = ctx.getTransform();
		const size = +(ctx.font.match(/([\d.]+)px/)?.[1] || 12);
		const pos = point(x, y);
		const align =
			({ center: 'CENTER', right: 'RIGHT', end: 'RIGHT' }[ctx.textAlign] || 'LEFT') +
			'_' +
			({ middle: 'MIDDLE', hanging: 'TOP', top: 'TOP' }[ctx.textBaseline] || 'BOTTOM');
		records.push({
			text: String(value),
			color: ink(ctx.fillStyle),
			pos,
			align,
			size,
			bold: ctx.font.includes('bold'),
			rotation: round((-Math.atan2(m.b, m.a) * 180) / Math.PI),
		});
	}
	const draw = {
		beginPath() {
			paths = [];
			path = null;
		},
		closePath() {
			if (path) path.closed = true;
		},
		moveTo,
		lineTo,
		rect,
		arc,
		bezierCurveTo: curve,
		quadraticCurveTo: curve,
		stroke: () => emit(false),
		fill: () => emit(true),
		fillText: text,
		strokeText: text,
		strokeRect: (...a) => box(...a, false),
		fillRect: (...a) => box(...a, true),
	};
	const recorder = new Proxy(ctx, {
		get(target, k) {
			if (Object.hasOwn(draw, k)) return draw[k];
			const v = target[k];
			return typeof v === 'function' ? v.bind(target) : v;
		},
		set(target, k, v) {
			target[k] = v;
			return true;
		},
	});
	sim.drawSymbol(index, recorder);
	return records;
}
