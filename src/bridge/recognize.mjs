// Inbound recognition only. No device search or catalog placement is performed.
// A stock package, a user's symbol and a previously exported CircuitJS part
// may use three different numbering schemes for the same logical terminals.
const models = new Set(
	'f M L R ThreePhaseMotor S a Nor O I Timer Or p ssd Nand And aout SevenSegDecoder sw Xor A v j ExtVoltage dd CC2 VarRail pt as pc JKFlipFlop cr CCVS VCCS VCVS InvertingSchmitt as2 DFlipFlop ctr Latch VCO PhaseComp DAC ADC T RelayCoil RelayContact dmux LEDArray RingCounter Lamp MotorProtectionSwitch m OTA dar mux Schmitt TFlipFlop rl CrossSwitch tt SCR SparkGap TunnelDiode tl Triac Diac Triode Unijunction Varactor Ammeter'.split(
		' ',
	),
);
export function modelFields(i) {
	const p = i.posts[0];
	const shape = [i.x.map((v, n) => v - (n % 2 ? p.y : p.x)), i.posts.map((q) => [q.x - p.x, q.y - p.y])];
	const json = JSON.stringify(shape);
	const out = { CircuitJSModel: i.tag, CircuitJSParameters: JSON.stringify(i.attrs) };
	for (let n = 0; n < json.length; n += 200) out['CircuitJSLayout' + n / 200] = json.slice(n, n + 200);
	return out;
}
export function description(part) {
	const p = part.props;
	return [
		part.device,
		part.name,
		part.mpn,
		part.supplierId,
		p['Manufacturer Part'],
		p['Supplier Part'],
		p['CircuitJS LCSC'],
		p['LCSC Part Name'],
		p['Sim Model Title'],
		p['型号'],
		p.Value,
	]
		.filter(Boolean)
		.join(' ');
}
const norm = (s) =>
	String(s ?? '')
		.toUpperCase()
		.replace(/[\s_~#/\\!()\-]/g, '');
const timerPins = [
	/^(DIS|DISCH|DISCHARGE|放电)$/,
	/^(TR|TRIG|TRIGGER|触发)$/,
	/^(TH|THR|THRES|THRESH|THRESHOLD|阈值)$/,
	/^(VCC|VDD|V\+|VS|电源)$/,
	/^(CV|CONT|CTRL|CTL|CON|CONTROL|CONTROLVOLTAGE|控制)$/,
	/^(OUT|Q|OUTPUT|输出)$/,
	/^(R|RST|RESET|复位)$/,
	/^(GND|VSS|地)$/,
];
const fetPins = [/^(G|GATE|栅极)$/, /^(S|SOURCE|源极)$/, /^(D|DRAIN|漏极)$/];
function byRole(pins, patterns) {
	const mapped = patterns.map((re) => pins.find((p) => re.test(norm(p.name))));
	if (mapped.every(Boolean) && new Set(mapped).size === patterns.length) return mapped;
}
function order(pins, patterns, numbers) {
	if (pins.length !== numbers.length) throw Error('模型引脚数量不符');
	const named = byRole(pins, patterns);
	if (named) return named;
	const sorted = numbers.map((n) => pins.find((p) => Number(p.num) === n));
	if (!sorted.every(Boolean) || new Set(sorted).size !== pins.length) throw Error('无法核对引脚编号');
	for (const [n, p] of sorted.entries()) {
		const role = patterns.findIndex((re) => re.test(norm(p.name)));
		if (role >= 0 && role !== n) throw Error('引脚名与封装脚号冲突');
	}
	return sorted;
}
function geometry(props, tag, pins, attrs) {
	if (!models.has(tag) || !props.CircuitJSLayout0) return;
	let s = '';
	for (let n = 0; n < 1024 && props['CircuitJSLayout' + n]; n++) s += props['CircuitJSLayout' + n];
	const [x, posts] = JSON.parse(s);
	const ordered = Array.from({ length: pins.length }, (_, n) => pins.find((p) => Number(p.num) === n + 1));
	if (
		!Array.isArray(x) ||
		x.length !== 4 ||
		!Array.isArray(posts) ||
		posts.length !== pins.length ||
		!ordered.every(Boolean) ||
		posts.some((p) => !Array.isArray(p) || p.length !== 2) ||
		![...x, ...posts.flat()].every((n) => Number.isSafeInteger(n) && Math.abs(n) < 1e6)
	)
		throw Error('自绘符号的接点信息不完整');
	return { tag, x, posts, attrs, pins: ordered };
}
const next = (a, b) => [a[0] + b[0], a[1] + b[1]];
export function recognize(part, xy) {
	const { pins, props: p } = part,
		tag = p.CircuitJSModel;
	const text = description(part);
	const attrs = tag ? JSON.parse(p.CircuitJSParameters || '{}') : {};
	if (tag) {
		const own = geometry(p, tag, pins, attrs);
		if (own) return own;
		if (['M', 'L', 'O', 'A', 'aout'].includes(tag) && pins.length === 1)
			return { tag, x: [0, 0, 56, 0], posts: [[0, 0]], pins, attrs };
	}
	const timer = /(?:^|[^A-Z0-9])(?:(?:NE|SA|SE|TS|TLC|LM|LMC|ICM7)?555[A-Z0-9-]*|C695838)(?:$|[^A-Z0-9])/i;
	if (tag === 'Timer' || (!tag && pins.length === 8 && (timer.test(text) || byRole(pins, timerPins)))) {
		const ordered = order(
			pins,
			timerPins,
			tag && !p['CircuitJS LCSC'] ? [1, 2, 3, 4, 5, 6, 7, 8] : [7, 2, 6, 8, 5, 3, 4, 1],
		);
		const small = tag && !(+attrs.f & 1) ? 2 : 1;
		const posts = [
			[0, 16],
			[0, 48],
			[0, 64],
			[32, -16],
			[32, 80],
			[64, 32],
			[64, 16],
			[48, 80],
		];
		return {
			tag: 'Timer',
			x: [0, 0, 32 * small, 0],
			posts: posts.map((a) => a.map((n) => n * small)),
			pins: ordered,
			attrs: { ...attrs, f: small === 1 ? 5 : 4 },
		};
	}
	const pm = /\b(AO3401A?|C5122001|P[- ]?MOS(?:FET)?|P[- ]?CHANNEL)\b|P沟道/i.test(text);
	const nm = /\b(2N7002[A-Z0-9-]*|C727149|AO3400A?|N[- ]?MOS(?:FET)?|N[- ]?CHANNEL)\b|N沟道/i.test(text);
	if (tag === 'f' || (!tag && (pm || nm))) {
		const isP = tag ? !!(+attrs.f & 1) : pm;
		if (!tag && nm && pm) throw Error('无法确定 MOS 管极性');
		const role = isP ? [fetPins[0], fetPins[2], fetPins[1]] : fetPins;
		const known = /\b(AO340[01]A?|2N7002|C5122001|C727149)\b/i.test(text);
		if (!known && !tag && !byRole(pins, role)) throw Error('需标注 MOS 管 G、S、D 引脚');
		const ordered = order(pins, role, tag && !p['CircuitJS LCSC'] ? [1, 2, 3] : isP ? [1, 3, 2] : [1, 2, 3]);
		const [g, a, b] = ordered.map(xy);
		const center = a.map((v, n) => Math.round((v + b[n]) / 2));
		const vertical = Math.abs(center[1] - g[1]) > Math.abs(center[0] - g[0]);
		const axis = vertical ? 1 : 0;
		const delta = center[axis] - g[axis];
		const end = [0, 0];
		end[axis] = (Math.sign(delta) || 1) * Math.max(40, Math.abs(delta));
		const flip = vertical ? a[0] > b[0] : a[1] < b[1];
		const side = (flip ? -1 : 1) * 16;
		const offset = vertical ? [-side, 0] : [0, side];
		return {
			tag: 'f',
			pins: ordered,
			x: [0, 0, ...end],
			posts: [
				[0, 0],
				next(end, offset),
				next(
					end,
					offset.map((n) => -n),
				),
			],
			attrs: { vt: 1.5, be: 0.02, ...attrs, f: ((tag ? +attrs.f : 32) & ~9) | (isP ? 1 : 0) | (flip ? 8 : 0) },
		};
	}
}
// Place the logical part near its footprint. Never land a generated post on
// an unrelated terminal or wire endpoint, including when pin orders differ.
export function placeModel(model, xy, used, connect) {
	const targets = model.pins.map(xy);
	const center = (pts) =>
		[0, 1].map((n) => Math.round((Math.min(...pts.map((p) => p[n])) + Math.max(...pts.map((p) => p[n]))) / 2));
	const a = center(targets),
		b = center(model.posts);
	const base = a.map((v, n) => v - b[n]);
	for (let step = 0; step < 500; step++) {
		const offset =
			step === 0
				? [0, 0]
				: [Math.ceil(step / 4) * 8 * (step % 2 ? 1 : -1), Math.ceil(step / 4) * 8 * (step % 4 < 2 ? 1 : -1)];
		const pos = next(base, offset);
		const pts = model.posts.map((p) => next(p, pos));
		if (pts.some((p, i) => used.has(String(p)) && String(p) !== String(targets[i]))) continue;
		for (const [i, p] of pts.entries()) {
			used.add(String(p));
			connect(p, targets[i]);
		}
		return {
			tag: model.tag,
			x: model.x.map((v, i) => v + pos[i % 2]),
			attrs: model.attrs,
			custom: true,
			posts: pts.map(([x, y]) => ({ x, y })),
		};
	}
	throw Error('无法为额外引脚安排位置');
}
