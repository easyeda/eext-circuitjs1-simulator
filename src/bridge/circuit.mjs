import { symbolDrawing } from './drawing.mjs';
import { validate } from './model.mjs';

// Use the live element list, not the order of top-level XML records: model
// definitions, scopes and sliders are interleaved with the actual elements.
const metadata = new Set(['o', 'adj', 'h', 'tm', 'dm', 'ccm', 'clm']);
export function extract(sim, xml = sim.exportCircuit()) {
	const doc = new DOMParser().parseFromString(xml, 'application/xml');
	if (doc.documentElement.tagName !== 'cir' || doc.querySelector('parsererror'))
		throw Error('无法解析 CircuitJS 电路。');
	const elements = sim.getElements(),
		items = [];
	let index = 0;
	for (const node of doc.documentElement.children) {
		const tag = node.tagName;
		if (metadata.has(tag)) continue;
		const element = elements[index++];
		if (element?.getXmlTag() !== tag) throw Error('图元顺序与仿真器不一致，请暂停后重试。');
		const posts = Array.from({ length: element.getPostCount() }, (_, n) => element.getPost(n));
		if (!posts.length) continue; // only graphical annotations and floating scopes
		if (posts.some((p) => !p || !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y)))
			throw Error(tag + ' 的引脚坐标无效');
		const attrs = Object.fromEntries([...node.attributes].map((a) => [a.name, a.value]));
		const x = attrs.x.trim().split(/\s+/).map(Number);
		delete attrs.x;
		if (tag === 'rw') {
			const route = node.textContent
				.trim()
				.split(';')
				.map((pair) => pair.split(',').map(Number));
			if (route.length < 2) throw Error('无法读取折线坐标。');
			for (let n = 1; n < route.length; n++)
				if (String(route[n - 1]) !== String(route[n]))
					items.push({ tag: 'w', x: [...route[n - 1], ...route[n]], attrs: {}, live: true });
			continue;
		}
		const item = {
			tag,
			x,
			attrs,
			posts,
			live: true,
			index: index - 1,
			type: element.getType().replace(/Elm$/, ''),
		};
		if (tag === 'w' && x[0] === x[2] && x[1] === x[3]) continue;
		try {
			validate([item]);
		} catch (e) {
			if (['ln', 'g', 'w'].includes(tag)) throw e;
			item.custom = true;
		}
		if (tag !== 'w') {
			item.drawing = symbolDrawing(sim, index - 1, posts[0]);
			if (!item.drawing.length) throw Error('未能读取符号图形 ' + tag);
		}
		items.push(item);
	}
	if (index !== elements.length) throw Error('仿真器图元读取不完整');
	if (items.length) validate(items);
	return items;
}

export function addScopes(sim) {
	if (!sim.showScope) throw Error('请重新编译并同步支持示波器的 CircuitJS1 仿真器。');
	const candidates = sim.getElements().map((el, index) => ({ tag: el.getXmlTag(), index }));
	const order = ['l', 'c', 'r', 'd', 'z', 'LED', 'v', 'i', 't', 's', 'R', 'ln'];
	const picked = new Set();
	for (const tag of order) {
		const el = candidates.find((e) => e.tag === tag);
		if (el && sim.showScope(el.index)) picked.add(el.index);
		if (picked.size === 3) return 3;
	}
	for (const { tag, index } of candidates) {
		if (!picked.has(index) && order.includes(tag) && sim.showScope(index)) picked.add(index);
		if (picked.size === 3) break;
	}
	return picked.size;
}
