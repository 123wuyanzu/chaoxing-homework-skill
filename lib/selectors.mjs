/* 页面选择器与文案的集中配置
 *
 * 目的：页面改版时只改这一个文件，不用去三个脚本里翻。
 *
 * 分三类，因为用途不同：
 *   DOM      —— 纯 CSS 选择器字符串，可序列化后注入页面（cx-page.js 用）
 *   TEXTS    —— 页面上会出现的中文文案，用于定位按钮或判断状态
 *   PATTERNS —— 正则，只在 Node 侧使用（不能序列化进页面）
 *   UPLOAD   —— 上传组件专用（Node 侧）
 *
 * 改版排查顺序：先跑 `run.mjs probe` 看 signals，哪个为 false 就改对应项。
 */

/** 注入页面的纯字符串选择器 */
export const DOM = {
  // —— 题目结构 ——
  questionRoot: '.questionLi, .TiMu',
  questionLi: '.questionLi',
  tiMu: '.TiMu',
  markName: 'h3, .mark_name, .Zy_TItle, .clearfix',
  typeInput: 'input[id^="answertype"], input[name^="type"]',

  // —— 选项 ——
  answerBg: '.answerBg',
  numOption: '.num_option, .answer_p, .after',
  chosenClass: 'check_answer',
  optionFallback: 'li',

  // —— 主观题编辑器 ——
  textarea: 'textarea',
  iframe: 'iframe',
  saveBtn: '[onclick*=saveQuestion]',

  // —— 页面动作 ——
  nextBtn: '[onclick*=getTheNextQuestion]',
  jumpFn: 'getTheQuestionByStart',
  submitText: '交卷',
  submitFn: 'finalSubmit',
  editorInstants: 'UE.instants',
  answerInputPrefix: 'answer',
};

/** 页面文案（用于找元素或判断状态，不做精确相等匹配的都在这） */
export const TEXTS = {
  preview: '整卷预览',
  selectFile: '选择本地文件',
  reupload: '重新上传',
  uploadSuccess: '上传成功',
  parsing: '作品解析中',
  confirm: '确定',
  submitTask: '提交任务',
  answerRecord: '作答记录',
};

/** 正则（仅 Node 侧） */
export const PATTERNS = {
  previewUrl: /exam\/preview|examRelationId=/i,
  examUrl: /reVersionTestStartNew/i,
  answerPage: /ai-evaluate\/v2\/answer/i,
  uploadApi: /uploadNew|upload\/file/i,
  watermarkStudentId: /[^\s]*\d{9,}/g,
};

/** 上传组件（Node 侧） */
export const UPLOAD = {
  fileInput: 'input[type=file]',
  confirmSelector: 'p.sure, .sure, [class*=sure]',
  triggerTextRe: /选择本地文件|重新上传/,
  successTextRe: /上传成功/,
  /** OCR 兜底用的短词（DOM 判据失效时从画面里认） */
  successTextOcr: '上传成功',
  persistedRe: /重新上传|作品解析中/,
  uploadApiRe: /uploadNew|upload\/file/i,

  /* ---- 路径 B：UEditor 编辑器内嵌附件 ----
   * 入口在工具栏，按钮是运行期生成的 edui 类名；点击必须真实鼠标事件。
   * 上传控件在独立 iframe（attachment.html）里，有两个同名 input[name=file]，
   * 只注第一个——注两个会插两张卡片。 */
  editorAttachBtn: '.edui-for-attachment_new, .edui-for-attachment',
  editorDialog: '.edui-dialog',
  editorConfirmTextRe: /^(确定|确认|完成)$/,
  /** 卡片插入编辑器的标志（div.editor-iframe） */
  editorCardRe: /editor-iframe/g,
};

/** 给页面注入用的精简版（只带字符串，避免正则被序列化） */
export function forPage() {
  return { ...DOM };
}
