import type { MailFolder, MailMessage } from '../types';

type Person = { email: string; name?: string | null };

export function readerPeople(messages: MailMessage[], contacts: Person[], senders: Person[] = []) {
  const names = new Map<string, string>();
  const people = new Map<string, Person>();
  for (const p of contacts) {
    if (p.name && !p.name.includes('@')) names.set(p.email.toLowerCase(), p.name);
  }
  function add(p: Person) {
    const key = (p.email || p.name)?.trim().toLowerCase();
    if (!key) return;
    if (p.name && !p.name.includes('@')) names.set(key, p.name);
    if (!people.has(key)) people.set(key, p);
  }
  for (const message of [...messages].reverse()) {
    add({ email: message.from_email ?? '', name: message.from_name });
    for (const p of [...message.to_recipients ?? [], ...message.cc_recipients ?? []]) add(p);
  }
  senders.forEach(add);
  return { people: [...people.values()], names };
}

export function readerName(p: Person, names?: ReadonlyMap<string, string>) {
  if (p.name?.trim() && !p.name.includes('@')) return p.name.trim();
  return names?.get(p.email.toLowerCase()) || p.email.split('@')[0].split(/[._-]+/).filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ') || p.name || p.email;
}

export function archiveDestination(folders: readonly MailFolder[], provider?: string) {
  return folders.find(f => f.folder_id.toLowerCase() === 'archive' || /^archives?$/i.test(f.display_name.trim()))?.folder_id
    ?? (provider === 'gmail' ? 'archive' : undefined);
}

/** Display only: never change the subject used for replies or threading. */
export function listSubject(subject: string, sender?: string | null, address?: string | null) {
  let external = false;
  let jira = /\bjira\b/i.test(sender ?? '') || /^jira[+@.-]/i.test(address ?? '');
  const text = subject.trim().replace(/^(?:(?:re|fw|fwd|tr|rép)\s*:\s*|\[(?:external|externe|jira)\]\s*)+/i, prefix => {
    external = /\[(?:external|externe)\]/i.test(prefix);
    jira ||= /\[jira\]/i.test(prefix);
    return '';
  });
  return { text, external, jira: jira || /^\(\s*[A-Z][A-Z0-9_]+-\d+\s*\)/.test(text) };
}
