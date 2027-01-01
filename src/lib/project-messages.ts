import type { Locale } from '../shared/protocol'

const en = {
  project: 'Manage project',
  thread: 'Manage thread',
  name: 'Project name',
  optionalName: 'Project name (defaults to folder name)',
  title: 'Thread title',
  save: 'Save',
  invalid: 'Enter a single line of up to 120 characters.',
  removed: 'This project was removed. Choose a workspace to send your draft.',
  archive: 'Archive thread',
  archived: 'Archived threads',
  archivedNote: 'This thread is archived.',
  empty: 'No archived threads',
  restore: 'Restore',
  remove: 'Remove project',
  confirmRemove: (name: string) => `Remove “${name}” from AgentShell? Files in the folder will be kept.`,
  hasThreads: 'Only empty projects can be removed. Archived threads also belong to this project.',
  count: (name: string, count: number) => `${name}, ${count} ${count === 1 ? 'thread' : 'threads'}`,
}

const zhCN: typeof en = {
  project: '管理项目',
  thread: '管理线程',
  name: '项目名称',
  optionalName: '项目名称（默认为目录名）',
  title: '线程标题',
  save: '保存',
  invalid: '请输入 1–120 个字符，不能换行。',
  removed: '项目已移除，请重新选择工作空间后发送草稿。',
  archive: '归档线程',
  archived: '已归档线程',
  archivedNote: '此线程已归档。',
  empty: '暂无已归档线程',
  restore: '恢复',
  remove: '移除项目',
  confirmRemove: (name) => `从 AgentShell 移除“${name}”？目录中的文件会保留。`,
  hasThreads: '只能移除空项目。已归档线程仍属于该项目。',
  count: (name, count) => `${name}，${count} 个线程`,
}

export const projectMessages: Record<Locale, typeof en> = { en, 'zh-CN': zhCN }
