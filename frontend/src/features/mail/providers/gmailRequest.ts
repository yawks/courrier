// Pacing and quota cooldowns are shared across provider instances for an account.
type Job = () => Promise<void>;
type AccountQueue = {
  active: number; exclusive: boolean; timer?: ReturnType<typeof setTimeout>;
  foreground: Job[]; summaries: Job[]; nextRequest: number;
};
const accounts = new Map<string, AccountQueue>();

function drain(queue: AccountQueue) {
  if (queue.timer !== undefined || queue.exclusive || queue.active >= 4) return;
  if (!queue.foreground.length && !queue.summaries.length) return;
  // Preserve ordering for foreground operations (including writes).
  if (queue.foreground.length && queue.active) return;
  const delay = queue.nextRequest - Date.now();
  if (delay > 0) {
    queue.timer = setTimeout(() => {
      queue.timer = undefined;
      drain(queue); // Another response may have extended the quota cooldown.
    }, delay);
    return;
  }
  queue.exclusive = queue.foreground.length > 0;
  const next = (queue.exclusive ? queue.foreground : queue.summaries).shift()!;
  queue.active++;
  queue.nextRequest = Date.now() + 100;
  void next().finally(() => {
    queue.active--;
    queue.exclusive = false;
    drain(queue);
  });
  drain(queue);
}

export async function gmailRequest(accountId: string, url: string, options: RequestInit, summary = false): Promise<Response> {
  let state = accounts.get(accountId);
  if (!state) {
    state = { active: 0, exclusive: false, foreground: [], summaries: [], nextRequest: 0 };
    accounts.set(accountId, state);
  }
  const account = state;
  const read = (options.method ?? 'GET').toUpperCase() === 'GET';
  const queue = summary && read ? account.summaries : account.foreground;
  return new Promise<Response>((resolve, reject) => {
    let attempt = 0;
    const request = async () => {
      try {
        const response = await fetch(url, options);
        const body = response.status === 403 ? await response.clone().text() : '';
        const limited = response.status === 429 || (response.status === 403
          && /quota exceeded|userRateLimitExceeded|rateLimitExceeded/i.test(body));
        if (!limited) { resolve(response); return; }

        const retryAfter = response.headers.get('Retry-After');
        const seconds = retryAfter === null ? NaN : Number(retryAfter);
        const retryAt = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(retryAfter ?? '');
        account.nextRequest = Math.max(account.nextRequest, Date.now() + 60_000 * 2 ** attempt, Number.isFinite(retryAt) ? retryAt : 0);
        if (!read || attempt >= 1) resolve(response);
        else {
          attempt++;
          queue.unshift(request);
        }
      } catch (error) { reject(error); }
    };
    queue.push(request);
    drain(account);
  });
}
