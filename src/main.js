/* 应用入口：样式 + 挂载。
 * 框架无关：React / Angular 侧只需在挂载点调用 mount()。
 */
import './styles/index.css';
import { mount } from './app/boot.js';

const api = mount('#app');

/* 便于调试与外部集成（导出 PNG / 读取状态等后续可扩展） */
window.__app = api;

export default api;