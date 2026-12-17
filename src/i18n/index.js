import { TX } from './messages.js';

/* 语言属于运行时可变状态；通过 setLang 修改，t/tf 读取同一份 live 绑定 */
export const i18n = { lang: 'en' };

export function t(k) {
  const a = TX[k];
  return a ? a[i18n.lang === 'zh' ? 1 : 0] : k;
}

export function tf(k) {
  let s = t(k), i;
  for (i = 1; i < arguments.length; i++) s = s.split('{' + (i - 1) + '}').join(String(arguments[i]));
  return s;
}

export function setLang(lang) {
  i18n.lang = lang === 'zh' ? 'zh' : 'en';
  return i18n.lang;
}
