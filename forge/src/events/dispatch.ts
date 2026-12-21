import type { AnyEnvelope, Envelope, EventType } from '../contract';

export type Handlers = { [T in EventType]?: (event: Envelope<T>) => Promise<unknown> };

/**
 * Routes a verified event to its mirror. A type with no mirror yet is acknowledged and logged, so
 * the sender does not retry for days an event nothing here can use.
 */
export function dispatcher(handlers: Handlers, log: (line: string) => void) {
  return async (event: AnyEnvelope): Promise<void> => {
    const handle = handlers[event.type] as ((e: AnyEnvelope) => Promise<unknown>) | undefined;
    if (!handle) {
      log(`no mirror for ${event.type}`);
      return;
    }
    await handle(event);
  };
}
