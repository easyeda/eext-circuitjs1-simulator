import pako from 'pako';
import { attributes, parts } from './model.mjs';
import { POWER_FLAG } from './layout.mjs';

// Two separate ideal supplies with the same voltage need not be the same
// physical net. Reserve existing names before assigning new power flags.
export function powerNames(items) {
	const labels = items.filter((i) => i.tag === 'ln');
	const names = new Set(labels.map((i) => i.attrs.te.toUpperCase()));
	const result = new Map();
	for (const i of items) {
		if (i.tag !== 'R') continue;
		const wf = +(i.attrs.wf || 0);
		const wave = ['DC', 'AC', 'SQ', 'TRI', 'SAW', 'PULSE', 'NOISE', 'VAR'][wf] || 'SIG';
		const voltage = +i.attrs.maxv + +(i.attrs.bias || 0);
		if (!Number.isFinite(voltage)) continue;
		// A numeric EDA power flag produces both a label and its excitation
		// in CircuitJS. Only put the original flag back at that contact.
		const original = labels.find((l) => l.attrs.f & POWER_FLAG && l.x[0] === i.x[0] && l.x[1] === i.x[1]);
		if (original && !wf) {
			result.set(i, null);
			continue;
		}
		const base = wf
			? wave + '_' + Number((+i.attrs.maxv).toPrecision(6)) + 'V'
			: (voltage > 0 ? '+' : '') + Number(voltage.toPrecision(14)) + 'V';
		let name = base,
			n = 1;
		while (names.has(name.toUpperCase())) name = base + '_P' + ++n;
		names.add(name.toUpperCase());
		result.set(i, name);
	}
	return result;
}

const key = 'CircuitJSArchive';
const editable = { r: 'r', c: 'c', l: 'l', i: 'cu', s: 'p' };
const fields = [
	'CircuitJS',
	'CircuitJSModel',
	'CircuitJSLayout0',
	'CircuitJSParameters',
	'CircuitJSSettings',
	'Value',
	'开关状态',
	'Voltage[V]',
	'Frequency[Hz]',
	'Current[A]',
	'Voltage Offset[V]',
	'Phase[deg]',
	'Duty Cycle[%]',
];
const partList = (cs) => cs.filter((c) => !['sheet', 'nonElectrical_symbol'].includes(c.getState_ComponentType()));
const props = (c) => c.getState_OtherProperty() || {};
const ref = (c) => c.getState_Designator() || '';
const clean = (n) => +n.toFixed(7);

// Detect edits independently of EDA wire IDs, direction and enumeration order.
// This is a change detector, not an electrical connectivity test.
function signature(cs, ws) {
	const devices = cs
		.map((c) => {
			const p = props(c),
				kind = p.CircuitJS;
			const variable = Object.hasOwn(editable, kind) ? (kind === 's' ? '开关状态' : parts[kind][2]) : '';
			return JSON.stringify([
				c.getState_ComponentType(),
				ref(c),
				clean(c.getState_X()),
				clean(c.getState_Y()),
				c.getState_Rotation(),
				c.getState_Mirror(),
				c.getState_Net(),
				c.getState_Component()?.uuid,
				...fields.map((f) => (f === variable ? null : p[f])),
			]);
		})
		.sort();
	const lines = [];
	for (const w of ws) {
		const a = w.getState_Line().flat().map(clean);
		for (let i = 0; i < a.length; i += 4) {
			const pair = [a.slice(i, i + 2).join(), a.slice(i + 2, i + 4).join()].sort();
			lines.push(JSON.stringify([w.getState_Net(), ...pair]));
		}
	}
	const s = JSON.stringify([devices, lines.sort()]);
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
	return [s.length, h].join('/');
}

export async function saveCircuit(C, W, snapshot, members, ids, rails = []) {
	const cs = partList(await C.getAll());
	const id = members.keys().next().value ?? ids[0];
	const anchor = cs.find((c) => c.getState_PrimitiveId() === id);
	if (!anchor) throw Error('找不到保存仿真数据的器件');
	const values = [];
	for (const c of cs) {
		const p = props(c),
			kind = p.CircuitJS;
		if (!Object.hasOwn(editable, kind)) continue;
		const field = kind === 's' ? '开关状态' : parts[kind][2];
		values.push([ref(c), members.get(c.getState_PrimitiveId()), kind, String(p[field])]);
	}
	const stamp = signature(cs, await W.getAll());
	// 4.1.140 silently replaces overlong values with an empty string.
	const json = JSON.stringify([1, stamp, snapshot.count, snapshot.xml, values]);
	if (json.length > 8000000) throw Error('电路文件过大，无法随图页保存');
	const encoded = btoa(pako.deflate(json, { to: 'string' }));
	const chunks = encoded.match(/.{1,220}/g);
	if (chunks.length > 4096) throw Error('电路文件过大，无法随图页保存');
	const packed = { [key]: String(chunks.length) };
	rails.forEach((v, n) => (packed['CircuitJSRail' + n] = v));
	chunks.forEach((chunk, n) => (packed[key + n] = chunk));
	// Keep the archive in the page, never in localStorage or a path tied to
	// the exporting computer. EDA merges otherProperty entries by key.
	if (!(await C.modify(id, { otherProperty: { ...props(anchor), ...packed } }))) throw Error('写入回导数据失败');
	const stored = (await C.getAll()).find((c) => c.getState_PrimitiveId() === id);
	const saved = stored && props(stored);
	if (!saved || Object.entries(packed).some(([k, v]) => saved[k] !== v)) throw Error('回导数据保存不完整');
}

export function restoreCircuit(cs, ws) {
	const archives = cs.map(props).filter((p) => p[key]);
	if (archives.length !== 1) return;
	let record;
	try {
		const a = archives[0],
			n = Number(a[key]);
		if (!Number.isSafeInteger(n) || n <= 0 || n > 4096) return;
		const packed = Array.from({ length: n }, (_, i) => a[key + i]).join('');
		if (packed.length > 220 * n) return;
		const decoder = new pako.Inflate({ to: 'string' });
		let text = '';
		decoder.onData = (s) => {
			if (text.length + s.length > 8000000) throw Error('仿真数据过大');
			text += s;
		};
		if (!decoder.push(atob(packed), true) || decoder.err) return;
		record = JSON.parse(text);
	} catch {
		return;
	}
	if (!Array.isArray(record)) return;
	const [version, stamp, count, original, values] = record;
	if (
		version !== 1 ||
		!Number.isSafeInteger(count) ||
		count < 1 ||
		!Array.isArray(values) ||
		typeof original !== 'string' ||
		!/^\s*<cir[\s>]/.test(original) ||
		!/<\/cir>\s*$/.test(original) ||
		/<!DOCTYPE/i.test(original)
	)
		return;
	let changed = stamp !== signature(cs, ws),
		xml = original,
		updates = 0;
	if (!changed) {
		try {
			let doc, elements;
			for (const [designator, index, kind, previous] of values) {
				const c = cs.find((c) => ref(c) === designator);
				if (!c || !Object.hasOwn(editable, kind) || props(c).CircuitJS !== kind) throw Error('器件已更换');
				const field = kind === 's' ? '开关状态' : parts[kind][2];
				if (String(props(c)[field]) === previous) continue;
				if (!doc) {
					doc = new DOMParser().parseFromString(original, 'application/xml');
					elements = Array.from(doc.documentElement.children).filter(
						(n) => !['o', 'adj', 'h', 'tm', 'dm', 'ccm', 'clm'].includes(n.tagName),
					);
				}
				const node = elements[index];
				if (node?.tagName !== kind) throw Error('参数位置已改变');
				const attr = editable[kind];
				node.setAttribute(attr, String(attributes({ props: props(c) }, kind)[attr]));
				updates++;
			}
			if (updates) xml = new XMLSerializer().serializeToString(doc);
		} catch {
			changed = true;
			updates = 0;
		}
	}
	const scopes = (xml.match(/<o[\s>]/g) || []).length;
	return { xml, count, changed, restored: true, updates, scopes, warnings: [] };
}
