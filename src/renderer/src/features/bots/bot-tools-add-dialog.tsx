// Add a local skill or MCP server to a Bot.
import { useEffect, useState } from 'react'
import { Folder02Icon, ServerStack01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { botToolOf, isForChosenBots } from '@shared/bot-tools'
import type { BotView } from '@shared/bots'
import { displayTitle } from '@shared/marketplace'
import { Icon } from '@renderer/components/affect/app-shell'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { Dialog } from '@renderer/components/ui/dialog'
import { RingSpinner } from '@renderer/components/ui/spinner'
import { toast } from '@renderer/components/ui/toast'
import { giveToBot } from '@renderer/features/marketplace/for-bot'
import { useBusy, useConnectFlow } from '@renderer/features/marketplace/hooks'
import { matchesText } from '@renderer/features/marketplace/model'
import { ItemTile } from '@renderer/features/marketplace/tiles'
import { FindField, SetButton } from '@renderer/features/settings/controls'
import {
  SettingsDialogContent,
  SettingsDialogHeader,
} from '@renderer/features/settings/settings-dialog'
import { errorMessage } from '@renderer/lib/host'
import { useHostScope } from '@renderer/stores/host-scope'
import { busyKey } from '@renderer/stores/marketplace'
import { useHostAway } from '@renderer/stores/window-host'
import { useFoundTools, type FoundTool } from './bot-tools-found'
import {
  allTools,
  isForEveryone,
  keptTool,
  toolKey,
  useKeptToolText,
  useToolLibrary,
  type KeptTool,
  type ToolText,
} from './bot-tools-model'

const McpAddDialog = lazyPart(() =>
  import('@renderer/features/marketplace/mcp-review').then((module) => ({
    default: module.McpAddDialog,
  })),
)
const LocalSkillPreviewDialog = lazyPart(() =>
  import('@renderer/features/marketplace/local-skill-dialog').then((module) => ({
    default: module.LocalSkillPreviewDialog,
  })),
)

const SEARCH_DELAY_MS = 260
interface Offer extends ToolText {
  key: string
  /** The id it has in the library, once there. */
  id: string
  from: { kept: KeptTool } | { found: FoundTool }
}

function useOffers(bot: BotView, query: string) {
  const library = useToolLibrary()
  const keptText = useKeptToolText()
  // What was there as the dialog opened keeps its section, so nothing moves once it is added.
  const [before] = useState(
    () => new Set(allTools(library).map((tool) => toolKey(tool.kind, tool.kept.id))),
  )
  const [had] = useState(() => new Set(bot.ownTools?.map((item) => toolKey(item.kind, item.id))))
  const found = useFoundTools(bot.agentId)
  // One the computer no longer has can be installed again.
  const own = new Set(
    (bot.ownTools ?? [])
      .filter((item) => keptTool(item, library) !== null)
      .map((item) => toolKey(item.kind, item.id)),
  )
  const leaves = bot.installedTools === false
  const keptOffers: Offer[] = allTools(library)
    .filter((tool) => before.has(toolKey(tool.kind, tool.kept.id)))
    .map((tool) => ({
      ...keptText(tool),
      key: toolKey(tool.kind, tool.kept.id),
      id: tool.kept.id,
      from: { kept: tool },
    }))
    .filter(
      (offer) =>
        !query ||
        matchesText(
          [
            offer.title,
            offer.line,
            'kept' in offer.from ? offer.from.kept.kept.name : null,
            ...('kept' in offer.from && offer.from.kept.kind === 'skill'
              ? [
                  displayTitle(offer.from.kept.kept.name),
                  offer.from.kept.kept.displayName,
                  offer.from.kept.kept.description,
                ]
              : []),
          ],
          query,
        ),
    )
  const foundOffers: Offer[] = found
    .map((tool) => ({
      ...tool,
      key: tool.addedAs ?? tool.key,
      id: tool.key,
      from: { found: tool },
    }))
    .filter(
      (offer) => !query || matchesText([offer.title, displayTitle(offer.title), offer.line], query),
    )
  // What the Bot does not have although the computer does: all of it, or what other Bots have.
  const apart = (offer: Offer) => leaves || (isChosenOnly(offer) && !had.has(offer.key))
  return {
    installed: [
      ...(leaves ? foundOffers : []),
      ...keptOffers.filter((offer) => query || apart(offer)),
    ],
    own,
  }
}

const isChosenOnly = (offer: Offer): boolean =>
  'kept' in offer.from && isForChosenBots(offer.from.kept.kept)

export function BotToolsAddDialog({
  bot,
  initialQuery = '',
  onClose,
}: {
  bot: BotView
  initialQuery?: string
  onClose: () => void
}) {
  const { t } = useTranslation('bots')
  const scope = useHostScope()
  const [query, setQuery] = useState(initialQuery)
  const [settled, setSettled] = useState(initialQuery.trim())
  const [folder, setFolder] = useState<string | null>(null)
  const [byHand, setByHand] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query.trim()), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [query])
  const offers = useOffers(bot, settled)
  const none = offers.installed.length === 0
  const card = (offer: Offer) => (
    <OfferCard key={offer.key} bot={bot} offer={offer} own={offers.own.has(offer.key)} />
  )
  const chooseFolder = async () => {
    const path = await scope.api.dialogs.openProject()
    if (path) setFolder(path)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <SettingsDialogContent className="kbt-dialog">
        <SettingsDialogHeader title={t('tools.addTitle', { name: bot.name })} />
        <div className="kbt-find">
          <FindField
            value={query}
            onChange={setQuery}
            label={t('tools.search')}
            clearLabel={t('tools.clearSearch')}
            autoFocus
            deferComposing
          />
        </div>
        <div className="kbt-offers">
          {offers.installed.length > 0 && (
            <section aria-label={t('tools.onComputer')}>
              <h3>{t('tools.onComputer')}</h3>
              <div className="kbt-cards">{offers.installed.map(card)}</div>
            </section>
          )}
          {none && (
            <p className="kbt-none">
              {settled ? t('tools.noMatch', { query: settled }) : t('tools.marketEmpty')}
            </p>
          )}
        </div>
        <footer className="kbt-foot">
          <SetButton
            variant="ghost"
            icon={<Icon icon={Folder02Icon} size={15} />}
            onClick={() => void chooseFolder()}
          >
            {t('tools.fromFolder')}
          </SetButton>
          <SetButton
            variant="ghost"
            icon={<Icon icon={ServerStack01Icon} size={15} />}
            onClick={() => setByHand(true)}
          >
            {t('tools.byHand')}
          </SetButton>
        </footer>
        {/* Inside the dialog, so each opens over it and gives the focus back to it. */}
        <PartBoundary>
          {byHand && <McpAddDialog open onOpenChange={setByHand} onAdded={() => {}} />}
          {folder !== null && (
            <LocalSkillPreviewDialog folders={[folder]} onClose={() => setFolder(null)} />
          )}
        </PartBoundary>
      </SettingsDialogContent>
    </Dialog>
  )
}

function OfferCard({ bot, offer, own }: { bot: BotView; offer: Offer; own: boolean }) {
  const { t } = useTranslation('bots')
  const scope = useHostScope()
  const offline = useHostAway(scope.hostId) !== null
  const [working, setWorking] = useState(false)
  const skillBusy = useBusy(busyKey('skill', offer.id))
  const serverBusy = useBusy(busyKey('mcp', offer.id))
  const flow = useConnectFlow(offer.id)
  const busy = working || skillBusy || serverBusy || (flow !== null && flow.phase !== 'failed')
  const { from } = offer
  const everyones = 'kept' in from && bot.installedTools !== false && isForEveryone(from.kept, bot)

  const get = async () => {
    if ('kept' in from) {
      const { kind, kept } = from.kept
      const via = isForChosenBots(kept) ? undefined : 'computer'
      await giveToBot(scope, [botToolOf(kind, kept, via)])
      return
    }
    await from.found.add()
  }
  const add = async () => {
    if (busy) return
    setWorking(true)
    try {
      await get()
    } catch (error) {
      toast(t('tools.failed', { error: errorMessage(error) }), undefined, { tone: 'warning' })
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="kbt-card">
      <span className="kbt-card__tile">
        <ItemTile subject={offer.subject} />
      </span>
      <span className="kbt-card__text">
        <b title={offer.title}>{offer.title}</b>
        <small title={offer.line}>{offer.line}</small>
      </span>
      {busy ? (
        <span className="kbt-card__state" role="status" aria-label={t('tools.adding')}>
          <RingSpinner aria-hidden />
        </span>
      ) : own || everyones ? (
        <span className="kbt-card__state" role="status">
          <Icon icon={Tick02Icon} size={13} />
          {own ? t('tools.addedMark') : t('tools.carried')}
        </span>
      ) : (
        <SetButton
          size="sm"
          aria-label={t('tools.addNamed', { name: offer.title })}
          disabled={offline}
          onClick={() => void add()}
        >
          {t('tools.add')}
        </SetButton>
      )}
    </div>
  )
}
