/** Kettu's tools as a session's agent has them now. */
export interface GivenTools {
  groups: readonly string[]
  /** Whether it can list managed servers the user lets it use, with at least one there. */
  servers: boolean
}
