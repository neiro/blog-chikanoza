import { loadTurnstile } from './turnstile';

function setup() {
  document.querySelectorAll<HTMLElement>('[data-new-year-poll]').forEach((root) => {
    if (root.dataset.ready) return;
    root.dataset.ready = 'true';
    const ru = root.dataset.locale === 'ru';
    const form = root.querySelector('form')!;
    const fields = form.querySelector('fieldset')!;
    const radios = Array.from(form.querySelectorAll<HTMLInputElement>('input[name=choice]'));
    const counts = form.querySelectorAll<HTMLElement>('[data-count]');
    const status = form.querySelector<HTMLElement>('[role=status]')!;
    const retry = form.querySelector<HTMLButtonElement>('[type=button]')!;
    const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    const box = form.querySelector<HTMLElement>('[data-verification]')!;
    let token = '';
    let widget: string | undefined;
    let pending = false;
    let complete = false;
    let checking = false;

    function problem(message: string) {
      token = '';
      status.textContent = message;
      submit.disabled = true;
      submit.hidden = true;
      retry.hidden = false;
    }
    function failedCheck() {
      if (complete || pending) return;
      problem(ru ? 'Не прошла проверка. Выбор остался.' : 'Verification failed. Your choice is still here.');
    }
    async function verify() {
      if (checking || pending || complete || token || !retry.hidden) return;
      checking = true;
      status.textContent = ru ? 'Проверяем…' : 'Verifying…';
      try {
        await loadTurnstile();
        if (!root.isConnected) return;
        const service = window.turnstile!;
        if (widget) return service.reset(widget);
        widget = service.render(box, {
          sitekey: root.dataset.key,
          action: 'new_year_poll',
          language: ru ? 'ru' : 'en',
          size: box.clientWidth < 300 ? 'compact' : 'normal',
          retry: 'never',
          callback: (value: string) => {
            if (complete || pending || !retry.hidden) return;
            token = value;
            submit.disabled = !value;
            status.textContent = '';
          },
          'expired-callback': failedCheck,
          'timeout-callback': failedCheck,
          'error-callback': failedCheck,
        });
      } catch {
        failedCheck();
      } finally {
        checking = false;
      }
    }

    async function request(choice?: string) {
      if (pending || complete) return;
      pending = true;
      fields.disabled = submit.disabled = true;
      submit.hidden = false;
      retry.hidden = true;
      status.textContent = choice ? (ru ? 'Считаем голос…' : 'Recording vote…') : ru ? 'Загрузка…' : 'Loading…';
      try {
        const res = await fetch('/api/comments/v1/polls/new-year-sleep-2026', {
          credentials: 'same-origin',
          signal: AbortSignal.timeout(15000),
          ...(choice
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ choice, turnstileToken: token }),
              }
            : {}),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 429)
            return problem(ru ? 'Слишком часто. Повтори через минуту.' : 'Please try again in a minute.');
          if (data.error?.code === 'POLL_COOKIE_REQUIRED')
            return problem(ru ? 'Разреши cookie для этого сайта.' : 'Allow cookies for this site.');
          throw new Error('POLL_UNAVAILABLE');
        }
        if (!data.choice) {
          if (choice) throw new Error('VOTE_NOT_CONFIRMED');
          fields.disabled = false;
          status.textContent = '';
          return;
        }
        complete = true;
        submit.hidden = box.hidden = true;
        let total = 0;
        radios.forEach((radio, i) => {
          radio.checked = radio.value === data.choice;
          counts[i].hidden = false;
          counts[i].textContent = String(data.counts[i]);
          total += data.counts[i];
        });
        status.textContent = (ru ? 'Голос учтён. Всего голосов: ' : 'Vote counted. Total votes: ') + total;
      } catch {
        if (choice) problem(ru ? 'Не удалось подтвердить голос. Проверь ещё раз.' : 'Vote not confirmed. Try again.');
        else problem(ru ? 'Не удалось загрузить опрос.' : 'Could not load the poll.');
      } finally {
        token = '';
        pending = false;
      }
    }

    form.onchange = () => {
      if (!widget) void verify();
    };
    retry.onclick = async () => {
      // A lost response can hide a successful vote. Read it before retrying.
      await request();
      if (!fields.disabled && radios.some((r) => r.checked)) void verify();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const selected = radios.find((r) => r.checked);
      if (selected && token && !submit.disabled) void request(selected.value);
    };
    void request();
  });
}

setup();
document.addEventListener('astro:page-load', setup);
