import path from 'node:path'
import type { PublishPlan } from '@shared/agent-host'
import type { GithubPublish } from '../marketplace/github-publish'
import type { MarketIcons } from '../marketplace/icons'
import type { PluginConverter } from '../marketplace/plugin-conversions'
import type { PublishDrafts } from '../marketplace/publish-drafts'
import type { PublishStaging } from '../marketplace/publish-staging'
import type { MarketTools } from '../marketplace/publish-tools'
import type { Handlers } from '../rpc'

interface Dependencies {
  tools: MarketTools
  drafts: PublishDrafts
  staging: PublishStaging
  github: GithubPublish
  converter: PluginConverter
  icons: MarketIcons
  changed(): void
  setPublisher(handle: string): Promise<void>
}

export function marketPublishHandlers({
  tools,
  drafts,
  staging,
  github,
  converter,
  icons,
  changed,
  setPublisher,
}: Dependencies) {
  async function checkZip(
    folder: string,
    sourceLabel: string,
    draftId: string | null,
  ): Promise<PublishPlan> {
    let keep = false
    try {
      const plan = await tools.checkFolder(folder, draftId)
      // Keep the unpacked files only if the user can continue with this plan.
      keep = Boolean(plan.ask || plan.convertible || plan.candidates?.length)
      return { ...plan, sourceLabel, ...(keep ? { stagedPath: folder } : {}) }
    } finally {
      if (!keep) await staging.discard(folder)
    }
  }

  return {
    'market.publishDrafts': async () => {
      await drafts.ready
      return { drafts: drafts.list() }
    },
    // Saved as the publisher types, so Published is not told: its list reads drafts on its own.
    'market.saveDraftEdits': ({ path: folder, listingId, manifest, edits }) =>
      drafts.saveEdits(folder, listingId, manifest, edits),
    'market.discardPublishDraft': async ({ id }) => {
      await drafts.remove(id)
      changed()
    },
    'market.published': async () => {
      await drafts.ready
      return tools.published()
    },
    'market.setPublisher': ({ handle }) => tools.renamePublisher(handle),
    'market.updateListing': ({ id, change }) => tools.updateListing(id, change),
    'market.writeListingText': ({ id, locale, text }) => tools.writeListingText(id, locale, text),
    'market.uploadScreenshot': ({ id, type, data }) => tools.uploadScreenshot(id, type, data),
    'market.screenshot': ({ shot }) => icons.waited(shot, 'preview'),
    'market.withdrawVersion': ({ id, version }) => tools.withdrawVersion(id, version),
    'market.deleteListing': ({ id }) => tools.deleteListing(id),
    'market.versionFiles': ({ id, version }) => tools.versionFiles(id, version),
    'market.checkFolder': async ({ path: folder, draftId }) => {
      await drafts.ready
      if (folder.toLowerCase().endsWith('.zip')) {
        const stagedDir = await staging.stageLocalZipFile(folder)
        return checkZip(stagedDir, path.basename(folder), draftId ?? null)
      }
      return tools.checkFolder(folder, draftId ?? null, staging.githubOf(folder))
    },
    'market.checkGithubPublish': async (request) => {
      await drafts.ready
      return github.plan(request)
    },
    'market.githubAccess': ({ repository }) => tools.githubAccess(repository, true),
    'market.claimListing': ({ id }) => tools.claimListing(id),
    'market.createSourceDraft': ({ id }) => tools.createSourceDraft(id),
    'market.checkSourceDraft': async ({ id, draft: draftId }) => {
      await drafts.ready
      const found = await tools.sourceDraft(id, draftId)
      const { repository, folder, follow, draft } = found
      const release = draft.tag ? `/releases/tag/${encodeURIComponent(draft.tag)}` : ''
      return github.plan(
        {
          url: `https://github.com/${repository}${release}`,
          subpath: folder,
          follow: draft.tag ? 'release' : follow,
          ...(draft.commit ? { commit: draft.commit } : {}),
        },
        { listing: id, id: draftId },
      )
    },
    'market.dismissSourceDraft': ({ id, draft }) => tools.dismissSourceDraft(id, draft),
    'market.unpinField': ({ id, path: field }) => tools.unpinField(id, field),
    'market.checkZipPublish': async ({ fileName, dataBase64 }) => {
      await drafts.ready
      const stagedDir = await staging.stageZipBuffer(Buffer.from(dataBase64, 'base64'))
      return checkZip(stagedDir, fileName, null)
    },
    'market.discardPublishStaging': async ({ path: targetPath }) => {
      await staging.discard(targetPath)
    },
    'market.convertFolder': ({ path: folder }) => converter.folder(folder),
    'market.convertListing': ({ id }) => converter.listing(id),
    'market.publishFolder': async ({
      path: folder,
      draftId,
      visibility,
      notes,
      fixes,
      version,
      handle,
      listing,
    }) => {
      await drafts.ready
      // A first publish sets the publisher name before anything is uploaded, as the card does.
      if (handle !== undefined) await setPublisher(handle)
      const staged = staging.isStagedPath(folder)
      const result = await tools.publishFolder(folder, {
        draftId: draftId ?? null,
        visibility: visibility ?? null,
        notes: notes ?? null,
        ...(fixes ? { fixes } : {}),
        ...(version ? { version } : {}),
        listing: listing ?? null,
        ...(staged ? { ephemeral: true, github: staging.githubOf(folder) } : {}),
      })
      if (staged) await staging.discard(folder)
      return result
    },
  } satisfies Partial<Handlers>
}
