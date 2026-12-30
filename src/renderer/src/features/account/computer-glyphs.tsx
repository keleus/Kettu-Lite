import { ComputerIcon } from '@hugeicons/core-free-icons'
import { SystemLogo, type SystemLogoName } from '@renderer/components/system-logo'
import { systemLogoOf } from '@renderer/features/settings/remote-text'
import { Glyph } from '@renderer/features/shell/glyph'

function buttonSizeFor(logo: SystemLogoName, placement: 'activity-bar' | 'footer'): number {
  const base = logo === 'windows' ? 18 : 21
  return placement === 'footer' ? base * 0.8 : base
}

export function ComputersIcon({ size = 20, className }: { size?: number; className?: string }) {
  return <Glyph icon={ComputerIcon} size={size} className={className} />
}

/** Solid OS brand logo with masked Linux thickening, sized optically when placed on a sidebar button. */
export function ComputerOsLogo({
  platform,
  size = 18,
  buttonPlacement,
  className,
}: {
  platform: string
  size?: number
  buttonPlacement?: 'activity-bar' | 'footer'
  className?: string
}) {
  const logo = systemLogoOf(platform)
  if (!logo) {
    return <ComputersIcon size={size} className={className} />
  }
  const resolvedSize = buttonPlacement ? buttonSizeFor(logo, buttonPlacement) : size
  return <SystemLogo name={logo} size={resolvedSize} thickLinux className={className} />
}
