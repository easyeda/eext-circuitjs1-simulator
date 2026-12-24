import { currentPage, readSchematic, writeSchematic } from './schematic.mjs';
import { createProgress } from './progress.mjs';
import { extract, addScopes } from './circuit.mjs';

// Native confirm() is unavailable in some desktop iframe hosts.
function dialog(title, text, action, alternate = '取消') {
	const d = document.createElement('dialog');
	d.style.cssText =
		'font:14px/1.7 system-ui;color:#152c46;background:white;border:1px solid #c9d3dd;border-radius:10px;padding:24px;width:420px;max-width:80vw;box-shadow:0 16px 70px #001a3940';
	const h = document.createElement('strong');
	h.textContent = title;
	h.style.fontSize = '17px';
	const p = document.createElement('p');
	p.textContent = text;
	p.style.cssText = 'max-height:45vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere';
	const footer = document.createElement('div');
	footer.style.textAlign = 'right';
	d.append(h, p, footer);
	function button(label, primary) {
		const b = document.createElement('button');
		b.textContent = label;
		b.style.cssText =
			'padding:7px 16px;border:1px solid #cbd6e0;border-radius:5px;cursor:pointer;margin-left:10px;' +
			(primary ? 'color:white;background:#1466c3' : 'color:#203344;background:white');
		b.onclick = () => d.close(primary ? 'ok' : 'cancel');
		footer.append(b);
	}
	if (action) button(alternate, false);
	button(action || '知道了', true);
	document.body.append(d);
	return new Promise((resolve) => {
		d.onclose = () => {
			d.remove();
			resolve(d.returnValue === 'ok');
		};
		d.showModal();
	});
}

async function fromPage(api, sim, progress) {
	let result = await readSchematic(api, progress.update);
	if (result.damaged) {
		progress.hide();
		if (
			!(await dialog(
				'无法恢复仿真数据',
				'图页中的仿真数据不完整，或包含多份电路。按当前图页导入可能无法识别复杂器件。',
				'读取当前图页',
			))
		)
			return;
		result = await readSchematic(api, progress.update, true);
	}
	if (result.changed) {
		progress.hide();
		const current = await dialog(
			'检测到原理图已更改',
			'读取当前图页会识别自绘符号、商城器件和最新连线。恢复原电路会忽略导出后的改动。',
			'读取当前图页',
			'恢复导出时的电路',
		);
		if (current) result = await readSchematic(api, progress.update, true);
	}
	const { xml, count, warnings } = result;
	progress.hide();
	const summary =
		(result.restored ? '将恢复图页中保存的仿真电路，共 ' : '将载入 ') +
		count +
		' 个图元' +
		(result.updates ? '，同步 ' + result.updates + ' 项参数修改' : '') +
		(result.restored ? '' : '。按引脚匹配的器件使用通用仿真模型，请核对参数') +
		'。确认后将替换当前电路。请先保存需要保留的电路。\n保留已有示波器，缺少时自动打开最多三个。暂停状态会保留，直流稳态下波形可能是水平线。';
	if (
		!(await dialog(
			'从当前原理图导入',
			[summary, ...warnings].join('\n'),
			warnings.length ? '仅导入已识别部分' : '导入',
		))
	)
		return;
	await progress.update('loadCircuit');
	let scopes = 0;
	const running = sim.isRunning();
	const old = sim.exportCircuit();
	sim.setSimRunning(false);
	try {
		sim.importCircuit(xml, false, '嘉立创EDA 原理图');
		if (sim.getElements().length !== count) throw Error('仿真器没有完整载入电路');
		scopes = result.scopes || addScopes(sim);
	} catch (e) {
		sim.importCircuit(old, false);
		throw e;
	} finally {
		sim.setSimRunning(running);
	}
	await progress.finish('导入完成，已打开 ' + scopes + ' 个示波器');
}
async function toPage(api, sim, progress) {
	await progress.update('prepare');
	const page = await currentPage(api);
	const xml = sim.exportCircuit();
	const items = extract(sim, xml);
	const snapshot = { xml, count: sim.getElements().length };
	if (!items.length) {
		progress.hide();
		await dialog('空白电路', '当前没有带引脚的电路元件，无需写入原理图。');
		return;
	}
	progress.hide();
	if (
		!(await dialog(
			'导出到当前原理图',
			'将写入空白图页。所有符号按当前 CircuitJS 图形绘制，不加入 BOM 或 PCB。图页会随器件保存电路、模型和示波器设置，方便回导。',
			'导出',
		))
	)
		return;
	const { components, segments, adjusted, embedded, powers } = await writeSchematic(
		api,
		items,
		page,
		progress.update,
		snapshot,
	);
	await progress.update('fit');
	await api.dmt_EditorControl.zoomToAllPrimitives().catch(() => false);
	await progress.finish('导出完成');
	await dialog(
		'导出完成',
		'已创建 ' +
			components +
			' 个器件或网络标识，写入 ' +
			segments +
			' 段导线。' +
			(powers ? '已放置 ' + powers + ' 个电源符号。' : '') +
			(adjusted ? '已自动调整 ' + adjusted + ' 条连接的走线。' : '') +
			(embedded ? '已使用 ' + embedded + ' 个 CircuitJS 符号。' : '') +
			'已保存回导数据，请核对后保存图页。',
	);
}

let busy = false;
async function run(task) {
	if (busy) return;
	busy = true;
	try {
		if (typeof eda === 'undefined') throw Error('请在嘉立创EDA专业版扩展中使用此功能。');
		if (!window.CircuitJS1) throw Error('仿真器尚未就绪。');
		const progress = createProgress(task === fromPage ? '从嘉立创EDA导入' : '导出到嘉立创EDA');
		try {
			await task(eda, window.CircuitJS1, progress);
		} finally {
			progress.hide();
		}
	} catch (err) {
		await dialog('转换未完成', err.message || String(err));
	} finally {
		busy = false;
	}
}
window.doImportFromLCEDA = () => run(fromPage);
window.doExportToLCEDA = () => run(toPage);
