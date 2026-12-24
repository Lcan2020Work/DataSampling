/* 宿主适配层：把静态骨架注入挂载点，再启动内核。
 * React / Angular 组件内可复用：useEffect(() => { const app = mount(ref.current); return () => app.dispose(); }, [])
 * 注意：页面为单实例应用（ID 全局唯一），暂不支持同页多实例。
 */
import shellHtml from '../ui/shell.html?raw';
import {start} from './kernel.js';

let current = null;

export function mount(target) {
    const host = typeof target === 'string' ? document.querySelector(target) : target;
    if (!host) throw new Error('[app] mount target not found: ' + target);
    if (current) current.dispose();

    host.innerHTML = shellHtml;
    const runtime = start();
    let disposed = false;

    const api = {
        host,
        getState: runtime.state,
        dispose() {
            if (disposed) return;
            disposed = true;
            try {
                runtime.dispose();
            } catch (e) {
            }
            host.innerHTML = '';
            if (current === api) current = null;
            if (typeof window !== 'undefined' && window.__app === api) {
                try {
                    delete window.__app;
                } catch (e) {
                    window.__app = null;
                }
            }
        }
    };
    current = api;
    return api;
}

export function getApp() {
    return current;
}