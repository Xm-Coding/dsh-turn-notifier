import TYPERT_REMOTE from '../lib/typert.remote-client.js';

interface RemoteResult<T> {
  ok: boolean;
  value?: T;
  error?: { code?: string };
}

interface TurnNotifierApi {
  registerClient(request: Record<string, unknown>, signal?: AbortSignal): Promise<RemoteResult<unknown>>;
  claimAction(request: Record<string, unknown>, signal?: AbortSignal): Promise<RemoteResult<unknown>>;
  completeAction(request: Record<string, unknown>, signal?: AbortSignal): Promise<RemoteResult<unknown>>;
}

interface ClientContext {
  reflect?: { props?: Record<string, unknown> };
  effect(setup: () => Promise<() => void>): unknown;
  inject(services: string[], callback: (scope: ClientContext) => void): { dispose(): void };
  logger?: { warn(message: string): void };
  uiWorkspace?: { openSession(sessionId: string): void };
  uiSession?: {
    adapter?: {
      current?: {
        value?: { key?: string; props?: Record<string, unknown> };
        getSnapshot?: () => { key?: string; props?: Record<string, unknown> };
      };
    };
  };
  remote: {
    $mount(contribution: typeof TYPERT_REMOTE): Promise<() => void>;
    turnNotifier: TurnNotifierApi;
  };
}

const POLL_INTERVAL_MS = 1_000;
const NAVIGATION_TIMEOUT_MS = 5_000;
const NAVIGATION_POLL_MS = 100;

function currentSessionId(ctx: ClientContext): string {
  try {
    const source = ctx.uiSession?.adapter?.current;
    const binding = typeof source?.getSnapshot === 'function'
      ? source.getSnapshot()
      : source?.value;
    const fromProps = binding?.props?.sessionId;
    if (typeof fromProps === 'string') return fromProps;
    return typeof binding?.key === 'string' ? binding.key : '';
  } catch (_error) {
    return '';
  }
}

async function waitForSessionSelection(
  ctx: ClientContext,
  sessionId: string,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + NAVIGATION_TIMEOUT_MS;
  do {
    if (currentSessionId(ctx) === sessionId) return true;
    await wait(NAVIGATION_POLL_MS, signal);
  } while (!signal.aborted && Date.now() < deadline);
  return currentSessionId(ctx) === sessionId;
}

function focused(): boolean {
  try {
    return document.visibilityState === 'visible' && document.hasFocus();
  } catch (_error) {
    return false;
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function log(ctx: ClientContext, message: string): void {
  try {
    ctx.logger?.warn(`[dsh-turn-notifier] ${message}`);
  } catch (_error) {
    // Logging must never break the polling loop.
  }
}

export const inject = ['remote', 'uiWorkspace', 'uiSession'];

/**
 * Register this tab/window with the Host and claim notification actions. The
 * Remote namespace is mounted by this plugin, so it must be injected through
 * a child fiber after `$mount`; a static inject would wait for itself.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(async () => {
    const disposeMount = await ctx.remote.$mount(TYPERT_REMOTE);
    const controller = new AbortController();
    const clientId = crypto.randomUUID();
    let generation = 0;

    const start = async (api: TurnNotifierApi) => {
      const register = async () => {
        generation += 1;
        return api.registerClient({
          clientId,
          generation,
          sessionId: currentSessionId(ctx),
          focused: focused(),
          capabilities: ['open'],
        }, controller.signal);
      };

      try {
        const registration = await register();
        if (!registration.ok) log(ctx, 'client registration failed');
      } catch (_error) {
        log(ctx, 'client registration rejected');
      }

      while (!controller.signal.aborted) {
        await wait(POLL_INTERVAL_MS, controller.signal);
        if (controller.signal.aborted) return;
        try {
          const result = await api.claimAction({
            clientId,
            generation,
            sessionId: currentSessionId(ctx),
            focused: focused(),
          }, controller.signal);
          if (!result.ok || result.value === null || result.value === undefined) continue;
          const action = result.value;
          let status = 'failed';
          let errorCode = '';
          try {
            if (action.kind === 'open' && typeof action.sessionId === 'string' && ctx.uiWorkspace) {
              ctx.uiWorkspace.openSession(action.sessionId);
              if (await waitForSessionSelection(ctx, action.sessionId, controller.signal)) {
                status = 'opened';
              } else {
                errorCode = 'navigation-not-selected';
              }
            } else {
              errorCode = 'unsupported-action';
            }
          } catch (_error) {
            errorCode = 'navigation-failed';
          }
          await api.completeAction({
            clientId,
            generation,
            actionId: action.actionId,
            status,
            errorCode,
          }, controller.signal);
        } catch (_error) {
          log(ctx, 'action poll failed');
        }
      }
    };

    // Cordis 4.3 normalizes associated service keys to ':'. Older hosts
    // register the dotted key. Follow only one namespace to avoid double polling.
    const service = ctx.reflect?.props?.['remote:turnNotifier']
      ? 'remote:turnNotifier' : 'remote.turnNotifier';
    const follow = ctx.inject([service], (scope) => {
      void start(scope.remote.turnNotifier).catch(() => {
        log(ctx, 'action loop stopped');
      });
    });

    return () => {
      controller.abort();
      follow.dispose();
      disposeMount();
    };
  });
}
