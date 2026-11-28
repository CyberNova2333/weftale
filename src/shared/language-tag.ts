// SPDX-License-Identifier: AGPL-3.0-only
/** Text 与编辑器使用同一套语言标签，保留作者填写的大小写。 */
export const isLanguageTag = (tag: unknown): tag is string =>
  typeof tag === 'string' && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(tag)
