/**
 * Package-root anchor plugin.
 *
 * The client half is discovered from an enabled Loader entry whose `name`
 * resolves to a package manifest. Both functional rows use subpath names
 * (`…/watchman`, `…/spin-block`), which resolve to files rather than the
 * package root, so the client-module scan skips the whole package. This inert
 * entry gives the bundle a root address to be found through.
 *
 * It carries no behavior: no services, no configuration, no listeners.
 *
 * @module @local/dsh-watchman/anchor
 */

/** Display name of the anchor entry. */
export const name = 'watchman-client'

/** Nothing to do; the entry exists only so the client half has a package-root host row. */
export function apply(): void {}
