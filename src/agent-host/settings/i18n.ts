// Only settings tools and marketplace inspections need these catalogs. Keep them out of
// the desktop shell and utility processes that share the agent host's other messages.
import enSettings from '@shared/locales/en/settings.json'
import enUsage from '@shared/locales/en/usage.json'
import zhCNSettings from '@shared/locales/zh-CN/settings.json'
import zhCNUsage from '@shared/locales/zh-CN/usage.json'
import { hostI18n as i18n } from '../i18n'

i18n.addResourceBundle('en', 'settings', enSettings)
i18n.addResourceBundle('en', 'usage', enUsage)
i18n.addResourceBundle('zh-CN', 'settings', zhCNSettings)
i18n.addResourceBundle('zh-CN', 'usage', zhCNUsage)

type Loose = (key: string, params?: Record<string, string | number>) => string

/** A settings row's words in the user's language, from `settings` or as `usage:key`. */
export const tSettings = i18n.getFixedT(null, 'settings') as unknown as Loose

/** The same words in English, for the English name agents also get. */
export const tSettingsEnglish = i18n.getFixedT('en', 'settings') as unknown as Loose
