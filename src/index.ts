const PLUGIN_TAG = '[CircuitJS1]';
const IFRAME_ID = 'circuitjs1-bridge-sim';

export function activate(_status?: 'onStartupFinished', _arg?: string): void {}

// 打开仿真器 iframe 窗口
export async function openSimulator(): Promise<void> {
	try {
		await eda.sys_IFrame.openIFrame('/iframe/index.html', 1200, 800, IFRAME_ID, {
			title: 'CircuitJS1 双向互转',
			maximizeButton: true,
			minimizeButton: true,
			grayscaleMask: false,
		});
	}
	catch (err) {
		console.error(PLUGIN_TAG, 'openSimulator error:', err);
		eda.sys_Dialog.showInformationMessage(String(err), '无法打开 CircuitJS1');
	}
}

export function about(): void {
	eda.sys_Dialog.showInformationMessage(
		eda.sys_I18n.text('CircuitJS1-EasyEDA v', undefined, undefined, extensionConfig.version),
		eda.sys_I18n.text('About'),
	);
}
