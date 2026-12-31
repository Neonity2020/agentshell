import type { Locale } from '../shared/protocol'

const en = {
  title: 'Third-party model APIs',
  help: 'Add a compatible service to the model picker. Only use providers you trust with your chat and tool output.',
  add: 'Add provider',
  edit: 'Edit provider',
  name: 'Provider name',
  protocol: 'API protocol',
  model: 'Model ID',
  baseHelp: (path: string) => `Include the version prefix. AgentShell appends ${path}.`,
  key: 'API key',
  keepKey: 'Leave blank to keep the saved key',
  keyHelp:
    'Enter a key to save in private auth.json or name a server environment variable. The variable takes priority.',
  useDefault: 'Use this model for new sessions',
  save: 'Save provider',
  errors: {
    invalidName: 'Choose a unique provider name without spaces or slashes.',
    invalidUrl: 'Enter an HTTP(S) base URL without credentials, query, fragment or endpoint suffix.',
    invalidKey: 'Enter an API key or a valid environment variable name.',
    invalidModel: 'Enter the model ID supplied by the provider.',
    changedHost: 'Remove the saved key before switching this provider to another host.',
    keyFailed: 'Provider settings saved. The key could not be saved. Check the address and auth.json permissions.',
  },
}

const zhCN: typeof en = {
  title: '第三方模型 API',
  help: '添加后即可在模型列表中选择。服务商会收到对话内容和工具输出，请只使用可信服务。',
  add: '添加服务商',
  edit: '编辑服务商',
  name: '服务商名称',
  protocol: 'API 协议',
  model: '模型 ID',
  baseHelp: (path) => `请保留版本前缀，AgentShell 会自动追加 ${path}。`,
  key: 'API 密钥',
  keepKey: '留空保留已保存的密钥',
  keyHelp: '输入密钥可将其保存到私有的 auth.json 文件，也可填写服务端环境变量名。环境变量优先。',
  useDefault: '将此模型设为新会话默认模型',
  save: '保存服务商',
  errors: {
    invalidName: '请使用未被占用的服务商名称，不能包含空格或斜杠。',
    invalidUrl: '请填写 HTTP(S) 基础地址，不能包含凭据、查询参数、片段或接口后缀。',
    invalidKey: '请输入 API 密钥或有效的环境变量名。',
    invalidModel: '请输入服务商提供的模型 ID。',
    changedHost: '更换服务地址的主机前，请先移除已保存的密钥。',
    keyFailed: '服务商配置已保存，密钥保存失败。请检查服务地址和 auth.json 权限后重试。',
  },
}

export const providerMessages: Record<Locale, typeof en> = { en, 'zh-CN': zhCN }
