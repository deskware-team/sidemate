// 桌伴通行证那条线路的模型（单独一个文件、不引别的模块：清单读盘时用它把老清单里的通行证模型换成最新的，不会绕成循环引用）。
// 看图（vision）：DeepSeek-V4.1-Flash 本来就能看图（dsh 自带的 DeepSeek 线路也写着 text + image），
// 实测经通行证中转发 base64 图片能读出图里的字，所以写 true。
export const SIDEPASS_MODEL = {
  id: 'deepseek-flash',
  name: 'DeepSeek Flash',
  contextWindow: 1_000_000,
  maxTokens: 64_000,
  efforts: [],
  effortValues: {},
  vision: true,
  thinkingFormat: null,
}
export const sidepassModels = () => [{ ...SIDEPASS_MODEL, efforts: [], effortValues: {} }]
