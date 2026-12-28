import type { HostMethod } from './agent-host'

/** Local MCP entries never share identifiers with the Marketplace or a project. */
export const LITE_SERVER_PREFIX = 'lite:'

// Keep protocol IDs stable for paired hosts, old settings, and saved conversations.
const removedMethods = [
  'genui.promote',
  'market.catalog',
  'market.search',
  'market.skillRepository',
  'market.githubAccess',
  'market.saveDraftEdits',
  'market.answerPublish',
  'market.publishDrafts',
  'market.discardPublishDraft',
  'market.published',
  'market.setPublisher',
  'market.updateListing',
  'market.writeListingText',
  'market.uploadScreenshot',
  'market.screenshot',
  'market.withdrawVersion',
  'market.deleteListing',
  'market.versionFiles',
  'market.checkFolder',
  'market.checkGithubPublish',
  'market.claimListing',
  'market.createSourceDraft',
  'market.checkSourceDraft',
  'market.dismissSourceDraft',
  'market.unpinField',
  'market.checkZipPublish',
  'market.discardPublishStaging',
  'market.writeListing',
  'market.convertFolder',
  'market.convertListing',
  'market.publishFolder',
  'market.community',
  'market.communityListing',
  'market.people',
  'market.sharedListing',
  'market.communityNeeds',
  'market.communityFeatured',
  'market.communityWorkflow',
  'market.communityInstalled',
  'market.addCommunityWorkflow',
  'market.reportCommunity',
  'market.translateListing',
  'market.bundlePrepare',
  'tasks.publishWorkflow',

  'sessions.answerMemory',
  'sessions.undoMemory',
  'bots.memoryProposals',
  'bots.answerMemoryProposal',
] as const satisfies readonly HostMethod[]

export type RemovedHostMethod = Extract<
  HostMethod,
  `${'artifacts' | 'browser' | 'memory' | 'computer'}.${string}` | (typeof removedMethods)[number]
>

export function isRemovedHostMethod(method: string): method is RemovedHostMethod {
  return (
    /^(?:artifacts|browser|memory|sharing|computer)\./.test(method) ||
    removedMethods.some((item) => item === method)
  )
}

export function isRemovedSection(section: string): boolean {
  return (
    section === 'computer-use' ||
    section === 'remoteDesktop' ||
    section === 'browser' ||
    section === 'artifacts' ||
    section === 'memory' ||
    section === 'sharing'
  )
}

/** Local paths and error filenames for the host's management page, never file contents. */
export interface LiteProfileStatus {
  directory: string
  gateway: boolean
  invalidFile?: string
  configuredServers?: string[]
  configuredSkills?: string[]
}

const removedRows = new Set([
  'accessibility',
  'screen-recording',
  'always-allow-apps',
  'blocked-apps',
  'sidebar-remote-desktop',
  'sidebar-artifacts',
  'sidebar-marketplace',
  'marketplace-catalog',
  'always-allow-artifacts',
  'domain-memory',
  'browser-proxy',
  'allowed-sites',
  'remembered-sites',
])

export function isRemovedSetting(entry: {
  section: string
  row: string
  store?: string
  part?: string
}): boolean {
  return (
    (entry.section === 'remote' && entry.part === 'desktop') ||
    entry.row.startsWith('remote-desktop') ||
    isRemovedSection(entry.section) ||
    entry.store === 'memory' ||
    removedRows.has(entry.row)
  )
}
