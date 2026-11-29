/**
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 *
 * @description
 * Signals over Skeletor models and collections, made with the `Signal` that
 * `@lit-labs/signals` uses, so that Lit components can track Skeletor state
 * with fine-grained, auto-tracked reactivity instead of re-rendering the
 * whole component on every change.
 */
import { Signal } from '@lit-labs/signals';
import { createSignals } from '@converse/headless';

export const { attrSignal, collectionSignal } = createSignals(Signal);

const aggregated_signals = new WeakMap(); // Collection -> Signal.Computed

/**
 * Merge the child collections of every model in a parent collection into one
 * (optionally sorted) `Signal.Computed` snapshot (e.g. a single timeline
 * aggregated from many feeds).
 *
 * The computed reads `collectionSignal(parent)` plus, for each parent model,
 * `collectionSignal(childAccessor(model))`. Because every one of those reads is
 * auto-tracked, the aggregate recomputes when the parent gains or loses a model
 * AND when any child collection changes. No manual subscription bookkeeping.
 *
 * Memoized per parent collection: the first call binds `childAccessor` and
 * `comparator` for that parent (one aggregate view per parent collection),
 * mirroring how {@link collectionSignal} memoizes per collection.
 * @param {import('@converse/headless').Collection} parent
 * @param {(model: import('@converse/headless').Model) => import('@converse/headless').Collection} childAccessor
 * @param {(a: import('@converse/headless').Model, b: import('@converse/headless').Model) => number} [comparator]
 * @returns {import('@lit-labs/signals').Signal.Computed<import('@converse/headless').Model[]>}
 */
export function aggregatedCollectionSignal(parent, childAccessor, comparator) {
    let signal = aggregated_signals.get(parent);
    if (!signal) {
        const parent_signal = collectionSignal(parent);
        signal = new Signal.Computed(() => {
            const models = parent_signal.get().flatMap((m) => collectionSignal(childAccessor(m)).get());
            return comparator ? [...models].sort(comparator) : models;
        });
        aggregated_signals.set(parent, signal);
    }
    return signal;
}
