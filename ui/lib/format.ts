import { t } from '@/i18n'

export const folder = (path?: string) =>
  !path || path === '(default)' ? t('defaultProject') : path.split(/[/\\]/).filter(Boolean).pop() || path
export function projectOption(path: string) {
  const name = folder(path)
  return { value: path, label: name, detail: path !== '(default)' && path !== name ? path : undefined }
}
export const modelName = (model: string) => model.slice(model.indexOf('/') + 1)
export const duration = (ms?: number) =>
  ms == null
    ? '—'
    : ms < 60000
      ? t('seconds', Math.round(ms / 100) / 10)
      : ms < 3600000
        ? t('minutes', Math.floor(ms / 60000), Math.floor(ms / 1000) % 60)
        : t('hours', Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60)
export const stageName = (v: string) =>
  t(v === 'independent' ? 'independentReview' : v === 'caller' ? 'main' : v === 'review' ? 'approval' : v)
