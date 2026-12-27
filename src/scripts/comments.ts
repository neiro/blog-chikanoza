export {};
type Item = { id: string; authorName: string; body: string; createdAt: number };
type Translation = { commentId: string; status: string; text?: string };
declare global {
  interface Window {
    turnstile?: {
      render: (element: HTMLElement, options: Record<string, unknown>) => string;
      reset: (id: string) => void;
    };
  }
}
const words = {
  ru: {
    loading: 'Загружаем комментарии…',
    empty: 'Пока комментариев нет.',
    failed: 'Комментарии временно недоступны. Повторите попытку.',
    closed: 'Приём комментариев закрыт.',
    pending: 'Комментарий отправлен. Он появится после проверки.',
    invalid: 'Имя: от 2 до 60 символов. Комментарий: от 2 до 3000 символов.',
    bot: 'Подтвердите проверку перед отправкой.',
    rate: 'Слишком много попыток. Попробуйте позже.',
    translate: 'Перевести на русский',
    original: 'Показать оригинал',
    translated: 'Машинный перевод',
    unavailable: 'Перевод сейчас недоступен.',
    refresh: 'Проверка не прошла или истекла. Повторите её, текст останется в форме.',
  },
  en: {
    loading: 'Loading comments…',
    empty: 'No comments yet.',
    failed: 'Comments are temporarily unavailable. Please retry.',
    closed: 'Comment submissions are closed.',
    pending: 'Comment submitted. It will appear after review.',
    invalid: 'Name: 2-60 characters. Comment: 2-3000 characters.',
    bot: 'Complete the verification before submitting.',
    rate: 'Too many attempts. Please try later.',
    translate: 'Translate into English',
    original: 'Show original',
    translated: 'Machine translation',
    unavailable: 'Translation is currently unavailable.',
    refresh: 'Verification failed or expired. Try again. Your text will stay in the form.',
  },
};
let turnstileLoad: Promise<void> | undefined;
function loadTurnstile() {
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
function setup() {
  document.querySelectorAll<HTMLElement>('[data-comments]').forEach((root) => {
    if (root.dataset.ready) return;
    root.dataset.ready = 'true';
    const locale = root.dataset.locale === 'ru' ? 'ru' : 'en';
    const t = words[locale];
    const select = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    const status = select('[data-status]');
    const list = select('[data-list]');
    const form = select<HTMLFormElement>('[data-comment-form]');
    const more = select<HTMLButtonElement>('[data-more]');
    const retry = select<HTMLButtonElement>('[data-retry]');
    const resetChallenge = select<HTMLButtonElement>('[data-reset-challenge]');
    const auto = select<HTMLInputElement>('[data-auto-translate]');
    const postId = root.dataset.postId!;
    const endpoint = '/api/comments/v1';
    let cursor: string | null = null;
    let loaded = false;
    let busy = false;
    let enabled = false;
    let translationEnabled = false;
    let token = '';
    let widget: string | undefined;
    let challengeStarting = false;
    let submissionKey = crypto.randomUUID();
    const items = new Map<
      string,
      { item: Item; paragraph: HTMLElement; badge: HTMLElement; button: HTMLButtonElement; translated: boolean }
    >();
    try {
      auto.checked = localStorage.getItem('translateComments') === 'true';
    } catch {
      /* Optional preference. */
    }
    async function api(path: string, data?: unknown) {
      const response = await fetch(endpoint + path, {
        method: data ? 'POST' : 'GET',
        headers: data ? { 'Content-Type': 'application/json' } : {},
        body: data ? JSON.stringify(data) : undefined,
        credentials: 'omit',
        signal: AbortSignal.timeout(30000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.code || 'SERVICE_UNAVAILABLE');
      return result;
    }
    const node = (tag: string, text: string) => {
      const value = document.createElement(tag);
      value.textContent = text;
      return value;
    };
    async function translate(ids: string[], attempt = 0) {
      if (!translationEnabled) return;
      try {
        const result = await api('/translations', { postId, commentIds: ids, targetLocale: locale });
        const pending: string[] = [];
        for (const translation of result.items as Translation[]) {
          const row = items.get(translation.commentId);
          if (!row) continue;
          if (translation.status === 'translated' && translation.text) {
            row.paragraph.textContent = translation.text;
            row.badge.textContent = t.translated;
            row.button.textContent = t.original;
            row.translated = true;
          } else if (translation.status === 'pending' && attempt < 3) pending.push(translation.commentId);
          else if (translation.status === 'unavailable') row.badge.textContent = t.unavailable;
          row.button.disabled = false;
        }
        if (pending.length && root.isConnected)
          setTimeout(() => {
            if (root.isConnected) void translate(pending, attempt + 1);
          }, 2000);
      } catch {
        for (const id of ids) {
          const row = items.get(id);
          if (row) {
            row.badge.textContent = t.unavailable;
            row.button.disabled = false;
          }
        }
      }
    }
    function render(item: Item) {
      if (items.has(item.id)) return;
      const article = node('article', '');
      article.id = 'comment-' + item.id;
      const author = node('strong', item.authorName);
      const date = node('small', new Date(item.createdAt).toLocaleString(locale));
      const paragraph = node('p', item.body);
      const badge = node('small', '');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = t.translate;
      button.hidden = !translationEnabled;
      const row = { item, paragraph, badge, button, translated: false };
      items.set(item.id, row);
      button.onclick = () => {
        if (row.translated) {
          paragraph.textContent = item.body;
          badge.textContent = '';
          button.textContent = t.translate;
          row.translated = false;
        } else {
          button.disabled = true;
          void translate([item.id]);
        }
      };
      article.append(author, date, paragraph, badge, button);
      list.append(article);
    }
    async function load(next = false) {
      if (busy) return;
      busy = true;
      status.textContent = t.loading;
      const params = new URLSearchParams({ postId });
      if (next && cursor) params.set('cursor', cursor);
      try {
        const result = await api('/comments?' + params);
        if (!next) {
          list.replaceChildren();
          items.clear();
        }
        translationEnabled = result.translationEnabled === true;
        select<HTMLElement>('[data-translation-options]').hidden = !translationEnabled;
        for (const row of items.values()) row.button.hidden = !translationEnabled && !row.translated;
        for (const item of result.items as Item[]) render(item);
        cursor = result.nextCursor;
        more.hidden = !cursor;
        loaded = true;
        retry.hidden = true;
        enabled = result.submissionEnabled;
        form.hidden = !enabled;
        status.textContent = !enabled ? t.closed : items.size ? '' : t.empty;
        if (auto.checked && result.items.length) void translate(result.items.map((item: Item) => item.id));
      } catch {
        status.textContent = t.failed;
        retry.hidden = false;
        form.hidden = true;
      } finally {
        busy = false;
      }
    }
    function offerRetry() {
      token = '';
      resetChallenge.hidden = false;
      status.textContent = t.refresh;
    }
    async function challenge() {
      if (widget || challengeStarting || !enabled) return;
      if (!root.dataset.siteKey) {
        status.textContent = t.failed;
        return;
      }
      challengeStarting = true;
      try {
        await loadTurnstile();
        if (!root.isConnected) return;
        widget = window.turnstile!.render(select('[data-challenge]'), {
          sitekey: root.dataset.siteKey,
          size: select('[data-challenge]').clientWidth < 300 ? 'compact' : 'normal',
          action: 'comment',
          language: locale,
          callback: (value: string) => {
            token = value;
            resetChallenge.hidden = true;
            if (status.textContent === t.refresh || status.textContent === t.bot) status.textContent = '';
          },
          'expired-callback': offerRetry,
          'timeout-callback': offerRetry,
          'error-callback': offerRetry,
        });
      } catch {
        offerRetry();
      } finally {
        challengeStarting = false;
      }
    }
    resetChallenge.onclick = () => {
      if (busy || challengeStarting || !enabled) return;
      token = '';
      resetChallenge.hidden = true;
      status.textContent = t.bot;
      if (!widget) return void challenge();
      try {
        window.turnstile!.reset(widget);
      } catch {
        offerRetry();
      }
    };
    form.addEventListener('focusin', (event) => {
      if (event.target !== resetChallenge && resetChallenge.hidden) void challenge();
    });
    form.addEventListener('input', () => {
      submissionKey = crypto.randomUUID();
    });
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (busy || !enabled) return;
      const data = new FormData(form);
      const name = String(data.get('authorName') || '').trim();
      const text = String(data.get('body') || '').trim();
      if (
        Array.from(name).length < 2 ||
        Array.from(name).length > 60 ||
        Array.from(text).length < 2 ||
        Array.from(text).length > 3000
      ) {
        status.textContent = t.invalid;
        return;
      }
      if (!token) {
        if (!resetChallenge.hidden) {
          resetChallenge.focus();
          return;
        }
        status.textContent = t.bot;
        void challenge();
        return;
      }
      const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
      submit.disabled = true;
      busy = true;
      try {
        await api('/comments', {
          postId,
          authorName: name,
          body: text,
          submissionKey,
          turnstileToken: token,
          website: String(data.get('website') || ''),
        });
        (form.elements.namedItem('body') as HTMLTextAreaElement).value = '';
        submissionKey = crypto.randomUUID();
        status.textContent = t.pending;
      } catch (error) {
        const code = String(error);
        status.textContent = code.includes('RATE_LIMIT')
          ? t.rate
          : code.includes('BOT_')
            ? t.refresh
            : code.includes('VALIDATION')
              ? t.invalid
              : t.failed;
      } finally {
        busy = false;
        submit.disabled = false;
        token = '';
        if (status.textContent === t.refresh) offerRetry();
        else if (widget) window.turnstile?.reset(widget);
      }
    };
    auto.onchange = () => {
      try {
        localStorage.setItem('translateComments', String(auto.checked));
      } catch {
        /* Optional. */
      }
      if (auto.checked && items.size) void translate([...items.keys()].slice(-20));
    };
    retry.onclick = () => void load();
    more.onclick = () => void load(true);
    form.hidden = true;
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            if (!loaded) void load();
          }
        },
        { rootMargin: '300px' }
      );
      observer.observe(root);
    } else void load();
  });
}
setup();
document.addEventListener('astro:page-load', setup);
