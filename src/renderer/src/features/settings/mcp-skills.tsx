import '../marketplace/market-styles'
import { useState } from 'react'
import type { MarketServer } from '@shared/marketplace'
import { useHostScope } from '@renderer/stores/host-scope'
import { pendingSignInServer } from '../marketplace/sign-in-request'
import { useSignIn } from '../marketplace/use-sign-in'
import { BuiltInPage } from '../marketplace/builtin'

function SignIn({ server }: { server: MarketServer }) {
  return useSignIn(server).dialog
}

function RequestedSignIn() {
  const { hostId, useSettingsStore } = useHostScope()
  const [id] = useState(() => pendingSignInServer(hostId))
  const server = useSettingsStore((s) => s.settings.marketplace.mcp.find((item) => item.id === id))
  return server ? <SignIn server={server} /> : null
}

export default function McpSkills() {
  const { hostId } = useHostScope()
  return (
    <div className="mkt h-auto!">
      <div className="mkt-list">
        <BuiltInPage />
        <RequestedSignIn key={hostId} />
      </div>
    </div>
  )
}
