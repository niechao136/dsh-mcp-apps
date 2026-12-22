/**
 * Browser-side ownership and navigation state for MCP App artifacts.
 *
 * One content address is owned by at most one mounted App view at a time:
 * either the inline tool-row card or the right-sidebar tab. Opening the sidebar
 * view claims ownership, so the inline card unmounts its iframe and shows a
 * placeholder; disposing the tab releases the claim. Ownership is process-local
 * UI state and is deliberately not persisted.
 */
import { useSyncExternalStore } from 'react'

export type ArtifactOwner = 'inline' | 'sidebar'

interface ArtifactEntry {
  owner: ArtifactOwner
  mounted: Set<symbol>
}

const entries = new Map<string, ArtifactEntry>()
const listeners = new Set<() => void>()
const version = { current: 0 }

function notify(): void {
  version.current++
  for (const listener of listeners) listener()
}

export function subscribeArtifact(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const subscribe = subscribeArtifact

function getVersion(): number {
  return version.current
}

export interface ArtifactClaim {
  address: string
  token: symbol
  owner: ArtifactOwner
  /** True when this view currently owns (and may render) the artifact. */
  owns: boolean
}

export function claimArtifact(address: string, owner: ArtifactOwner): ArtifactClaim {
  const token = Symbol(owner)
  let entry = entries.get(address)
  if (!entry) {
    entry = { owner, mounted: new Set() }
    entries.set(address, entry)
  }
  // Sidebar wins over inline: opening the sidebar takes over an inline card.
  // A second sidebar mount is the same owner and remains allowed.
  if (owner === 'sidebar' || entry.owner === 'inline') {
    entry.owner = owner
  }
  entry.mounted.add(token)
  notify()
  return { address, token, owner, owns: entry.owner === owner }
}

export function releaseArtifact(address: string, token: symbol, owner: ArtifactOwner): void {
  const entry = entries.get(address)
  if (!entry) return
  entry.mounted.delete(token)
  if (entry.mounted.size === 0) {
    entries.delete(address)
  } else if (owner === 'sidebar' && entry.owner === 'sidebar') {
    // If only inline remains mounted after the sidebar tab closed, return
    // ownership to inline so it can resume rendering.
    const hasInline = [...entry.mounted].length > 0
    if (hasInline) entry.owner = 'inline'
  }
  notify()
}

export function artifactOwner(address: string): ArtifactOwner | undefined {
  return entries.get(address)?.owner
}

export function hasSidebarOwner(address: string): boolean {
  return entries.get(address)?.owner === 'sidebar'
}

/** Reactive hook returning the current owner for an address. */
export function useArtifactOwner(address: string | undefined): ArtifactOwner | undefined {
  useSyncExternalStore(subscribe, getVersion, getVersion)
  return address ? artifactOwner(address) : undefined
}

// Navigation capability installed by the client plugin when the host sidebar
// service is available. Inline cards and Turn entries use the same opener.
type ArtifactOpener = (address: string) => boolean

let opener: ArtifactOpener | undefined

export function setArtifactOpener(next: ArtifactOpener | undefined): void {
  opener = next
  notify()
}

export function artifactNavigationAvailable(): boolean {
  return opener !== undefined
}

export function useArtifactNavigationAvailable(): boolean {
  useSyncExternalStore(subscribe, getVersion, getVersion)
  return opener !== undefined
}

export function openArtifactInSidebar(address: string): boolean {
  if (!opener) return false
  // Claim before the host mounts the tab so the inline iframe unmounts first;
  // this guarantees at most one active App bridge at any instant.
  let entry = entries.get(address)
  if (!entry) {
    entry = { owner: 'sidebar', mounted: new Set() }
    entries.set(address, entry)
  }
  const previousOwner = entry.owner
  entry.owner = 'sidebar'
  notify()
  let opened = false
  try {
    opened = opener(address)
  } catch {
    opened = false
  }
  if (!opened) {
    if (entry && entry.mounted.size === 0) entries.delete(address)
    else if (entry) { entry.owner = previousOwner; notify() }
  }
  return opened
}
