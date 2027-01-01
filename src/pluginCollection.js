// Built-in collection-sensitive plugin state must retire at the collection
// commit, before any public slide event can act on its replacement.
// Keep this lifecycle channel private; public PluginContext and event order
// remain unchanged.
const subscriptions = new WeakMap()

export function onCollectionRevision(context, reset) {
  const subscription = { reset, revision: null }
  subscriptions.set(context, subscription)
  return () => {
    if (subscriptions.get(context) === subscription) subscriptions.delete(context)
  }
}

export function publishCollectionRevision(context, revision) {
  const subscription = subscriptions.get(context)
  if (!subscription || subscription.revision === revision) return
  subscription.revision = revision
  subscription.reset()
}
