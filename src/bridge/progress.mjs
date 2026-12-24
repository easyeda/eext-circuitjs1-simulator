// Stage ranges reserve room for work whose size is unknown at the start.
const stages = {
	readPage: ['正在读取当前图页', 0],
	readParts: ['正在读取器件和引脚', 5, 60],
	readWires: ['正在读取导线', 60],
	connect: ['正在分析网络连接', 65, 85],
	buildCircuit: ['正在生成仿真电路', 85],
	loadCircuit: ['正在载入并核对电路', 92],
	prepare: ['正在解析仿真电路', 0],
	checkPage: ['正在检查目标图页', 5],
	placeParts: ['正在放置器件和网络标识', 10, 65],
	route: ['正在规划导线路径', 65, 70],
	drawWires: ['正在绘制导线', 70, 95],
	sync: ['正在同步原理图', 95],
	lettering: ['正在整理符号文字', 95, 97],
	snapshot: ['正在核对回导数据', 97],
	fit: ['正在调整图页视图', 98],
	rollback: ['正在撤回本次写入', null],
};

export function progressState(stage, done, total) {
	const [label, start, end] = stages[stage];
	const fraction = total ? done / total : 0;
	return {
		label,
		percent: total ? Math.floor(start + (end - start) * fraction) : start,
		count: total ? done + ' / ' + total : '',
	};
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createProgress(title) {
	const panel = document.createElement('dialog');
	panel.className = 'cjs-progress';
	panel.setAttribute('aria-label', title);
	// Escape must not suggest that an in-flight editor operation was cancelled.
	panel.oncancel = (event) => event.preventDefault();
	panel.innerHTML = `
		<style>
			dialog.cjs-progress {
				box-sizing:border-box;width:min(420px,90vw);padding:24px 26px;
				background:white;color:#152c46;border:1px solid #c9d3dd;border-radius:12px;
				box-shadow:0 16px 70px #001a3940;font:14px/1.5 system-ui,sans-serif;
				font-variant-numeric:tabular-nums;
			}
			.cjs-progress::backdrop { background:#0b213c45 }
			.cjs-progress div { display:flex;justify-content:space-between;align-items:center;gap:10px }
			.cjs-progress strong { font-size:17px }
			.cjs-progress b { font-size:19px;color:#1466c3 }
			.cjs-progress progress { display:block;width:100%;height:10px;margin:15px 0 12px;
				border:0;border-radius:8px;overflow:hidden;accent-color:#1466c3 }
			.cjs-progress progress::-webkit-progress-bar { background:#e4edf7;border-radius:8px }
			.cjs-progress progress::-webkit-progress-value { background:#1466c3;border-radius:8px }
			.cjs-progress div:last-child { color:#486078 }
		</style>
		<div><strong></strong><b></b></div>
		<progress max="100"></progress>
		<div><span role="status"></span><output aria-live="off"></output></div>`;
	panel.querySelector('strong').textContent = title;
	const bar = panel.querySelector('progress');
	const number = panel.querySelector('b');
	const status = panel.querySelector('span');
	const count = panel.querySelector('output');
	let lastPaint = 0;
	function render({ label, percent, count: quantity }) {
		status.textContent = label;
		count.textContent = quantity;
		number.textContent = percent === null ? '' : percent + '%';
		bar.setAttribute('aria-label', label);
		if (percent === null) bar.removeAttribute('value');
		else bar.value = percent;
		if (!panel.open) {
			document.body.append(panel);
			panel.showModal();
		}
	}
	function hide() {
		if (panel.open) panel.close();
		panel.remove();
	}
	return {
		hide,
		async update(stage, done, total) {
			const now = performance.now();
			const opening = !panel.open;
			const repaint = opening || now - lastPaint >= 40;
			// Do not repaint for every item on large sheets. Always show stage boundaries.
			if (!repaint && done && done !== total) return;
			render(progressState(stage, done, total));
			if (repaint || stage === 'buildCircuit') {
				lastPaint = now;
				// Also works inside a minimised iframe where animation frames may be suspended.
				await delay(opening ? 20 : 0);
			}
		},
		async finish(label) {
			render({ label, percent: 100, count: '' });
			await delay(240);
			hide();
		},
	};
}
