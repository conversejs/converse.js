/**
 * Tells a duplicated tab apart from one that was reloaded, discarded or killed.
 *
 * Duplicating a tab copies its sessionStorage, and with it the session of a
 * tab that is still running, which the copy must not use. A tab that comes
 * back after having been discarded finds its own session, which it should.
 *
 * Each tab therefore keeps an id in sessionStorage and holds a Web Lock named
 * after it. The browser releases the lock once the page is gone, however it
 * went, so finding the lock taken means that the id was copied.
 *
 * @module utils/tab
 */
import log from '@converse/log';
import { IS_BROWSER } from './environment.js';

const TAB_ID_KEY = 'converse-tab-id';

/**
 * Whose data the sessionStorage held that this page was loaded with:
 *
 * - `own`: this tab's, or nobody's, if the tab is new
 * - `copied`: that of another tab, which is still running
 * - `unknown`: it can't be determined
 * @typedef {'own'|'copied'|'unknown'} TabStorageOrigin
 */

/** @type {Promise<TabStorageOrigin>|undefined} */
let origin;

/**
 * Takes the lock for the given tab id, if it's free, and holds it for as long
 * as the page lives.
 * @param {string} id
 * @returns {Promise<boolean>} Whether the lock was free.
 */
function holdTabLock(id) {
    return new Promise((resolve, reject) => {
        navigator.locks
            .request(`converse-tab-${id}`, { ifAvailable: true }, (lock) => {
                resolve(!!lock);
                return lock ? new Promise(() => {}) : undefined;
            })
            .catch(reject);
    });
}

/**
 * @returns {Promise<TabStorageOrigin>}
 */
async function claimTab() {
    // There are no tabs to duplicate in Node
    if (!IS_BROWSER) return 'own';

    // Only available in secure contexts
    if (!navigator.locks) return 'unknown';

    try {
        const id = sessionStorage.getItem(TAB_ID_KEY);
        if (id && (await holdTabLock(id))) return 'own';

        const new_id = crypto.randomUUID();
        sessionStorage.setItem(TAB_ID_KEY, new_id);
        await holdTabLock(new_id);
        return id ? 'copied' : 'own';
    } catch (e) {
        log.warn('claimTab: could not determine whether this tab was duplicated');
        log.warn(e);
        return 'unknown';
    }
}

/**
 * Determined once per page, since what is stored after that is the page's own.
 * @returns {Promise<TabStorageOrigin>}
 */
export function getTabStorageOrigin() {
    origin ??= claimTab();
    return origin;
}
