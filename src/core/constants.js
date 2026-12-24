/* 领域常量：网元、KEY、类型、数据源、频率栅格 */
export const SA2 = "system-ui,-apple-system,'Segoe UI','Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";
export const MO2 = "ui-monospace,'SF Mono',Menlo,Consolas,monospace";
export const TAU = Math.PI * 2;
export const KEYS = [-3, -2, -1, 0, 1, 2, 3, 4, 5];
export const NES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
export const MID = ['S2', 'S3', 'S4', 'S5'];
/* 默认类型/波段展示顺序：PORT → L → C（可在顶部操作栏切换为 PORT → C → L） */
export const TYPES = ['PORT', 'L', 'C'];
export const TYLB = {PORT: 'Port', C: 'C-Band', L: 'L-Band'};

export const SRC = [
    {id: 'tg', lb: 'Target', sh: 'T', kind: 'target'},
    {id: 'sm', lb: 'Sim', sh: 'S', kind: 'sim'}
];

/* 表格行高范围（px）：LINK Δ 矩阵 / OCM Gain-tilt 表，默认取最小值紧凑展示数据 */
export const TRH_L = {min: 30, max: 64, def: 30};
export const TRH_O = {min: 14, max: 40, def: 14};

export function sb(id) {
    for (let i = 0; i < SRC.length; i++) if (SRC[i].id === id) return SRC[i];
    return null;
}

export function colKeyOk(k) {
    if (sb(k)) return true;
    if (TYPES.indexOf(k) >= 0) return true;
    if (/^band_S[1-6]$/.test(k)) return true;
    if (/^ols_(tg|sm)$/.test(k)) return true;
    return false;
}

export function kd(kind) {
    return kind === 'target' ? null : [8, 4];
}

export const FREQ = [];
(function () {
    let i;
    for (i = 0; i < 32; i++) FREQ.push(186150 + i * 150);
    for (i = 0; i < 32; i++) FREQ.push(191400 + i * 150);
})();

export function bandOf(f) {
    return f < 191000 ? 'L' : 'C';
}
