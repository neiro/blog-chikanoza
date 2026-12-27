declare global {
  interface Window {
    turnstile?: {
      render: (element: HTMLElement, options: Record<string, unknown>) => string;
      reset: (id: string) => void;
    };
  }
}

let turnstileLoad: Promise<void> | undefined;
export function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  if (!turnstileLoad)
    turnstileLoad = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      const finish = (loaded: boolean) => {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        if (loaded && window.turnstile) return resolve();
        script.remove();
        reject(new Error('BOT_CHECK_UNAVAILABLE'));
      };
      const timer = setTimeout(() => finish(false), 15_000);
      script.onload = () => finish(true);
      script.onerror = () => finish(false);
      document.head.append(script);
    }).finally(() => {
      turnstileLoad = undefined;
    });
  return turnstileLoad;
}
