import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 构建默认输出单文件 dist/index.html，便于离线分发；
// 开发模式 npm run dev 走标准 ESM + HMR。
export default defineConfig({
  root: '.',
  base: './',
  plugins: [viteSingleFile()],
  build: {
    target: 'es2018',
    cssCodeSplit: false,
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 4096
  }
});