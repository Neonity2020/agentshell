import type { Locale } from '../shared/protocol'

const en = {
  general: 'General',
  page: 'Bot persona',
  bot: 'Bot',
  discard: 'Discard changes',
  confirmDiscard: (bot: string) => `Discard unsaved persona changes for “${bot}”?`,
  unsaved: 'Unsaved changes',
  title: 'Bot persona',
  scope: 'Applies to all chats with this bot starting next turn. These preferences go to the model, so omit secrets.',
  role: 'Role',
  style: 'Communication style',
  instructions: 'Working preferences',
  fill: 'Use example',
  clear: 'Clear fields',
  save: 'Save persona',
  saved: 'Persona saved for the next turn.',
  cleared: 'Persona cleared for the next turn.',
  example: {
    role: 'A patient programming tutor',
    style: 'Use plain language and short paragraphs. Explain new terms as they come up.',
    instructions:
      'Start with a small, runnable example.\nWhen debugging, explain the cause and show how to test the fix.',
  },
}

const zhCN: typeof en = {
  general: '常规',
  page: 'Bot 人格设定',
  bot: 'Bot',
  discard: '放弃修改',
  confirmDiscard: (bot) => `要放弃对「${bot}」人格设定的未保存修改吗？`,
  unsaved: '有未保存的修改',
  title: '人格设定',
  scope: '从下一轮起对该 Bot 的所有对话生效。设定会发送给模型，请勿填写密钥等敏感信息。',
  role: '角色定位',
  style: '表达风格',
  instructions: '行为偏好',
  fill: '填入示例',
  clear: '清空内容',
  save: '保存设定',
  saved: '人格设定已保存，从下一轮生效。',
  cleared: '人格设定已清空，从下一轮恢复默认。',
  example: {
    role: '耐心的编程导师',
    style: '用简明的中文和短段落回答，遇到新术语时顺手解释。',
    instructions: '讲解时先给一个可以运行的小例子。\n排查错误时，说明原因，再给出验证修复的方法。',
  },
}

export const personaMessages: Record<Locale, typeof en> = { en, 'zh-CN': zhCN }
