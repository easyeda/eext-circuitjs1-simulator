import { modelFields } from './recognize.mjs';
import { symbolRef, titleOf } from './symbols.mjs';
import { directionOf, POWER_FLAG } from './layout.mjs';
import {
	convert,
	segmentBatches,
	segments,
	kindOf,
	parts,
	properties,
	toXML,
	transistorPosts,
	validate,
} from './model.mjs';
import { saveCircuit, restoreCircuit, powerNames } from './roundtrip.mjs';
import { routeWires } from './routing.mjs';

export async function currentPage(api) {
	const d = await api.dmt_SelectControl.getCurrentDocumentInfo();
	if (d?.documentType !== 1 || !d.uuid) throw Error('请先打开原理图图页。');
	return d.tabId || d.uuid;
}
async function checkPage(api, page) {
	if ((await currentPage(api)) !== page) throw Error('图页已切换，转换已中止，请检查原图页。');
}
// EDA may report 882.5000000000001 for a terminal placed at 882.5.
// Remove binary roundoff before matching contacts or planning leads.
const coordinate = (n) => Number(n.toFixed(8));
async function pinsOf(api, id) {
	const pins = await api.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id);
	return (pins || []).map((p) => ({
		x: coordinate(p.getState_X()),
		y: coordinate(p.getState_Y()),
		name: String(p.getState_PinName() ?? ''),
		num: String(p.getState_PinNumber() ?? ''),
	}));
}
async function consistent(api) {
	if (api.sch_Document.waitForAllDocsConsistent) {
		const result = await api.sch_Document.waitForAllDocsConsistent();
		if (!result.ok) throw Error('图页尚未同步，请稍后重试。');
	}
}
export async function readSchematic(api, report = () => {}, liveOnly = false) {
	await report('readPage');
	const page = await currentPage(api);
	await consistent(api);
	const components = [];
	const source = (await api.sch_PrimitiveComponent.getAll()).filter(
		(c) => !['sheet', 'nonElectrical_symbol'].includes(c.getState_ComponentType()),
	);
	if (!liveOnly) {
		const saved = restoreCircuit(source, await api.sch_PrimitiveWire.getAll());
		if (!saved && source.some((c) => c.getState_OtherProperty()?.CircuitJSArchive)) {
			await checkPage(api, page);
			return { damaged: true };
		}
		if (saved) {
			await checkPage(api, page);
			await report('buildCircuit');
			return saved;
		}
	}
	// Net flags cannot be modified as regular parts in EDA 4.1. Signal
	// parameters live with the page archive and are indexed by net name.
	const railMap = new Map();
	for (const c of source) {
		const props = c.getState_OtherProperty() || {};
		for (let n = 0; n < 4096 && props['CircuitJSRail' + n]; n++) {
			const data = props['CircuitJSRail' + n];
			try {
				const [name] = JSON.parse(data);
				railMap.set(name, railMap.has(name) ? null : data);
			} catch {
				/* unusable metadata */
			}
		}
	}
	await report('readParts', 0, source.length);
	for (const c of source) {
		const type = c.getState_ComponentType();
		const flag = ['netflag', 'netport'].includes(type);
		const pins = flag
			? [{ x: coordinate(c.getState_X()), y: coordinate(c.getState_Y()) }]
			: await pinsOf(api, c.getState_PrimitiveId());
		components.push({
			type,
			rotation: c.getState_Rotation?.() ?? 0,
			mirror: c.getState_Mirror?.() ?? false,
			pins,
			net: c.getState_Net() || (flag ? c.getState_Name() : ''),
			name: c.getState_Name(),
			device: c.getState_Component()?.name || '',
			supplierId: c.getState_SupplierId?.() || '',
			mpn: c.getState_ManufacturerId?.() || '',
			ref: c.getState_Designator() || '',
			props: flag ? { CircuitJSRail: railMap.get(c.getState_Net()) } : c.getState_OtherProperty() || {},
		});
		await report('readParts', components.length, source.length);
	}
	await report('readWires');
	const wires = (await api.sch_PrimitiveWire.getAll()).map((w) => {
		const line = w.getState_Line();
		// In 4.1 getState_Line returns flattened x1,y1,x2,y2 pairs per WIRE group.
		const lines = Array.isArray(line[0]) ? line : [];
		if (!lines.length) {
			if (line.length % 4) lines.push(line);
			else for (let i = 0; i < line.length; i += 4) lines.push(line.slice(i, i + 4));
		}
		return { lines: lines.map((l) => l.map(coordinate)), net: w.getState_Net() };
	});
	await checkPage(api, page);
	await report('connect');
	const batches = segmentBatches(
		wires.flatMap((w) => w.lines),
		components.flatMap((c) => c.pins),
	);
	let step = batches.next();
	while (!step.done) {
		await report('connect', step.value.done, step.value.total);
		step = batches.next();
	}
	await report('buildCircuit');
	const { items, warnings } = convert({ components, wires }, step.value);
	return { xml: toXML(items), warnings, count: items.length };
}

export async function writeSchematic(api, items, page, report = () => {}, snapshot) {
	await report('checkPage');
	validate(items);
	await checkPage(api, page);
	await consistent(api);
	const C = api.sch_PrimitiveComponent,
		W = api.sch_PrimitiveWire;
	// Only an empty sheet can be safely rolled back: EDA merges touching wires into existing groups.
	if ((await C.getAll()).some((c) => c.getState_ComponentType() !== 'sheet') || (await W.getAll()).length) {
		throw Error('请打开空白原理图页后再导出，避免与已有电路合并。');
	}
	const ids = [],
		wireIds = new Set(),
		lines = [],
		refs = new Map();
	const occupied = new Set((await C.getAll('part', true)).map((c) => c.getState_Designator()));
	function track(c) {
		const id = c?.getState_PrimitiveId();
		if (!id) throw Error('CircuitJS 符号创建失败。');
		ids.push(id);
		return id;
	}
	const minX = Math.min(...items.flatMap((i) => [i.x[0], i.x[2]]));
	const minY = Math.min(...items.flatMap((i) => [i.x[1], i.x[3]]));
	let embedded = 0;
	const scale = 0.625;
	const pt = ([x, y]) => [150 + (x - minX) * scale, 650 - (y - minY) * scale].map((n) => +n.toFixed(4));
	// Split the original polylines at existing junctions before changing their shape.
	// Do this on the integer simulator grid so coordinate rounding cannot lose a T.
	const sourceLines = [],
		sourcePosts = [];
	for (const { tag, x, attrs, posts: actual } of items) {
		if (tag === 'w') {
			sourceLines.push(x);
			continue;
		}
		const posts =
			actual?.map((p) => [p.x, p.y]) ??
			(tag === 't' ? transistorPosts(x, attrs) : ['g', 'ln', 'R'].includes(tag) ? [x] : [x, x.slice(2)]);
		for (const [px, py] of posts) sourcePosts.push({ x: px, y: py });
	}
	// Live CircuitJS connects only at coincident posts. A wire passing
	// through an unrelated terminal must detour instead of creating a T.
	const links = items.every((i) => i.live)
		? sourceLines.map((x) => ({ a: pt(x), b: pt(x.slice(2)) }))
		: segments(sourceLines, sourcePosts).map(([a, b]) => ({ a: pt([a.x, a.y]), b: pt([b.x, b.y]) }));
	const spans = [];
	const power = powerNames(items);
	const members = new Map();
	const rails = [];
	const partCount = items.filter((i) => i.tag !== 'w').length;
	try {
		await report('placeParts', 0, partCount);
		for (const i of items) {
			const kind = kindOf(i),
				a = pt(i.x),
				b = pt(i.x.slice(2));
			if (kind === 'w') continue;
			await checkPage(api, page);
			const net = kind === 'g' ? 'GND' : kind === 'ln' ? i.attrs.te : power.get(i);
			if (power.has(i) && !net) continue; // synthetic excitation paired with an existing flag
			// Plain model conversions without live drawings can still supply
			// direction-preserving EDA network markers.
			if (net && !i.drawing) {
				links.push({ a, b: a });
				const dir = directionOf(i.x);
				if (kind === 'g') track(await C.createNetFlag('Ground', net, ...a, ((dir + 3) % 4) * 90));
				else if (kind === 'ln' && !(i.attrs.f & POWER_FLAG))
					track(await C.createNetPort('BI', net, ...a, ((dir + 2) % 4) * 90));
				else track(await C.createNetFlag('Power', net, ...a, ((dir + 1) % 4) * 90));
				await report('placeParts', ids.length, partCount);
				continue;
			}
			const targets = i.posts?.map((p) => pt([p.x, p.y])) ?? [a, b];
			const origin = [...targets[0]];
			// Move parallel, coincident bodies as a unit. Keep the original
			// junctions and reconnect the shifted pins with orthogonal leads.
			if (!i.custom && targets.length === 2 && (a[0] === b[0] || a[1] === b[1])) {
				const axis = a[0] === b[0] ? 1 : 0;
				const start = Math.min(a[axis], b[axis]),
					end = Math.max(a[axis], b[axis]);
				while (
					spans.some((s) => s.axis === axis && s.row === origin[1 - axis] && start < s.end && end > s.start)
				)
					origin[1 - axis] += 40;
				spans.push({ axis, start, end, row: origin[1 - axis] });
			}
			const symbolType = net ? (kind === 'ln' && !(i.attrs.f & POWER_FLAG) ? 19 : 18) : 2;
			const ref = await symbolRef(api, i, targets, scale, net, symbolType);
			const component = await C.create(ref, ...origin, undefined, 0, false, false, false);
			const id = track(component);
			embedded++;
			await checkPage(api, page);
			if (net) {
				// EDA may initially return a provisional part. Commit its network
				// and verify the actual type instead of relying on the display name.
				await component.setState_Net(net).done();
				if (kind === 'R' && +i.attrs.wf > 0) {
					const signal = JSON.stringify([net, i.x[2] - i.x[0], i.x[3] - i.x[1], i.attrs]);
					if (signal.length <= 220) rails.push(signal);
				}
				const current = await C.get(id);
				if (
					!current ||
					!['netflag', 'netport'].includes(current.getState_ComponentType()) ||
					current.getState_Net() !== net
				)
					throw Error(net + ' 网络标识写入失败');
				links.push({ a, b: a });
				await report('placeParts', ids.length, partCount);
				continue;
			}
			members.set(id, i.index);
			const prefix = i.custom ? (i.tag === 'f' ? 'Q' : 'U') : parts[kind][0];
			let next = (refs.get(prefix) || 0) + 1;
			while (occupied.has(prefix + next)) next++;
			refs.set(prefix, next);
			const name = titleOf(i);
			const otherProperty = i.custom
				? { ...modelFields(i), Value: name }
				: { ...properties(i), CircuitJSPostOrder: '1' };
			const changed = await C.modify(id, { designator: prefix + next, otherProperty, name });
			if (!changed) throw Error(prefix + next + ' 参数写入失败');
			const pins = await pinsOf(api, id);
			if (pins.length !== targets.length) throw Error(prefix + next + ' 符号引脚数量不符');
			for (const [n, target] of targets.entries()) {
				const pin = pins.find((p) => +p.num === n + 1);
				if (!pin) throw Error(prefix + next + ' 缺少对应引脚 ' + (n + 1));
				links.push({ a: [pin.x, pin.y], b: target, verticalFirst: a[0] === b[0] });
			}
			await report('placeParts', ids.length, partCount);
		}
		// Compensation wires are known only after reading the actual library pins.
		const routed = await routeWires(links, report);
		for (const line of routed.lines) lines.push(line);
		await report('drawWires', 0, lines.length);
		for (const [index, line] of lines.entries()) {
			await checkPage(api, page);
			const w = await W.create(line);
			const id = w?.getState_PrimitiveId();
			if (!id) throw Error('编辑器未接受第 ' + (index + 1) + ' 段导线（' + line.join(', ') + '）');
			wireIds.add(id);
			await report('drawWires', index + 1, lines.length);
		}
		await report('sync');
		await checkPage(api, page);
		await consistent(api);
		// EDA forces the name and designator visible when a component is
		// instantiated, even when the symbol definition hides them.
		const A = api.sch_PrimitiveAttribute;
		if (A && members.size) {
			const attrs = (await A.getAll()).filter(
				(a) =>
					members.has(a.getState_ParentPrimitiveId()) &&
					['Name', 'Designator'].includes(a.getState_Key()) &&
					a.getState_ValueVisible(),
			);
			for (const [n, a] of attrs.entries()) {
				await checkPage(api, page);
				if (!(await A.modify(a.getState_PrimitiveId(), { valueVisible: false, keyVisible: false })))
					throw Error('符号文字设置失败');
				await report('lettering', n + 1, attrs.length);
			}
			await consistent(api);
		}
		if (snapshot) {
			await report('snapshot');
			await checkPage(api, page);
			await saveCircuit(C, W, snapshot, members, ids, rails);
			await consistent(api);
			await checkPage(api, page);
		}
		return {
			powers: [...power.values()].filter(Boolean).length,
			components: ids.length,
			segments: lines.length,
			adjusted: routed.adjusted,
			embedded,
		};
	} catch (e) {
		await report('rollback');
		await checkPage(api, page);
		// Group IDs may have changed during merges. Only remove IDs from this operation.
		await consistent(api);
		const live = (await W.getAll())
			.filter((w) => {
				if (wireIds.has(w.getState_PrimitiveId())) return true;
				// Some builds re-key even isolated segments. Recognise exact endpoints in either direction.
				const points = w.getState_Line().flat();
				if (!points.length || points.length % 4) return false;
				for (let i = 0; i < points.length; i += 4) {
					const [x, y, u, v] = points.slice(i, i + 4);
					if (
						!lines.some(
							([a, b, c, d]) =>
								(a === x && b === y && c === u && d === v) ||
								(a === u && b === v && c === x && d === y),
						)
					)
						return false;
				}
				return true;
			})
			.map((w) => w.getState_PrimitiveId());
		const wiresOk = !live.length || (await W.delete(live));
		const partsOk = !ids.length || (await C.delete(ids));
		await consistent(api);
		const empty =
			(await W.getAll()).length === 0 && (await C.getAll()).every((c) => c.getState_ComponentType() === 'sheet');
		throw Error(e.message + (empty && wiresOk && partsOk ? '。已撤回本次写入。' : '。清理未完成，请检查图页。'));
	}
}
